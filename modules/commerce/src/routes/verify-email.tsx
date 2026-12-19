import { createFileRoute } from '@tanstack/react-router'
import { AlertCircle, CheckCircle2, Loader2, MailCheck, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { announceChange, onOtherTabChange } from '../commerce/account-events.ts'
import { getAuthCopy } from '../commerce/auth/auth-copy.ts'
import { resolveAuthErrorMessage } from '../commerce/auth/auth-errors.ts'
import { AuthShell, persistAuthLocale, resolveInitialAuthLocale } from '../commerce/auth/AuthShell.tsx'
import { commerceApi } from '../commerce/auth/client.ts'
import { type locale, messages } from '../commerce/messages.ts'
import { destination, destinationWithLocale } from '../commerce/return.ts'
import type { Settings } from '../commerce/settings.ts'
import { settingsCopy } from '../commerce/settings-copy.ts'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'

export const Route = createFileRoute('/verify-email')({ head: () => ({ meta: [{ name: 'robots', content: 'noindex, nofollow' }] }), component: VerifyEmailPage })

type Language = ReturnType<typeof locale>

interface AccountProbe {
  accountId: string
  scopeVersion: number
  session?: string
  settings?: Settings
}

const LEGACY_VERIFY_COOLDOWN_KEY = 'a7s.verify.cooldownUntil'
const VERIFY_COOLDOWN_PREFIX = 'a7s.verify.cooldownUntil:'
const VERIFY_PENDING_EMAIL_KEY = 'a7s.verify.pendingEmail'
const VERIFY_PENDING_TOKEN_KEY = 'a7s.verify.pendingToken'

function cooldownKey(scope: string): string {
  return VERIFY_COOLDOWN_PREFIX + scope
}

function readCooldownSeconds(scope: string): number {
  if (typeof window === 'undefined' || !scope) return 0
  try {
    const raw = window.localStorage.getItem(cooldownKey(scope))
    const until = raw ? Number(raw) : 0
    if (!Number.isFinite(until) || until <= Date.now()) return 0
    return Math.ceil((until - Date.now()) / 1000)
  } catch {
    return 0
  }
}

function writeCooldownSeconds(scope: string, seconds: number): void {
  if (!scope || seconds <= 0) return
  try {
    window.localStorage.setItem(cooldownKey(scope), String(Date.now() + seconds * 1000))
  } catch {
    // Optional storage.
  }
}

function migrateLegacyCooldown(scope: string): void {
  try {
    const legacy = window.localStorage.getItem(LEGACY_VERIFY_COOLDOWN_KEY)
    window.localStorage.removeItem(LEGACY_VERIFY_COOLDOWN_KEY)
    const until = legacy ? Number(legacy) : 0
    if (Number.isFinite(until) && until > Date.now()) {
      writeCooldownSeconds(scope, Math.ceil((until - Date.now()) / 1000))
    }
  } catch {
    // Optional storage.
  }
}

function extractVerifyTokenAndScrubHash(): string {
  if (typeof window === 'undefined') return ''
  const url = new URL(window.location.href)
  const hashToken = new URLSearchParams(url.hash.slice(1)).get('verify-email')?.trim() ?? ''
  const token = hashToken || (url.searchParams.get('token')?.trim() ?? '')
  if (token) {
    url.hash = ''
    url.searchParams.delete('token')
    url.searchParams.delete('verify-email')
    window.history.replaceState(window.history.state, '', url.pathname + url.search)
  }
  return token
}

function VerifyEmailPage() {
  const [language, setLanguage] = useState<Language>('en')
  const [account, setAccount] = useState<AccountProbe | null>(null)
  const [checking, setChecking] = useState(true)
  const [verified, setVerified] = useState(false)
  const [needsSignIn, setNeedsSignIn] = useState(false)
  const [email, setEmail] = useState('')
  const [cooldown, setCooldown] = useState(0)
  const [cooldownScope, setCooldownScope] = useState('')
  const [busy, setBusy] = useState(false)
  const [statusMsg, setStatusMsg] = useState('')
  const [errorMsg, setErrorMsg] = useState('')

  const returnToRef = useRef('/account')
  const languageRef = useRef<Language>('en')
  const pendingTokenRef = useRef('')
  const controllerRef = useRef<AbortController | null>(null)
  languageRef.current = language
  const copy = messages[language]
  const words = settingsCopy[language]
  const ui = getAuthCopy(language)

  function handleLanguageChange(next: Language) {
    setLanguage(next)
    persistAuthLocale(next)
  }

  const targetDestination = useCallback((lang: Language) => {
    const target = returnToRef.current === '/verify-email' ? '/account' : returnToRef.current
    return destinationWithLocale(target, lang)
  }, [])

  const checkAndConfirm = useCallback(
    async (lang: Language, silent = false) => {
      const signal = controllerRef.current?.signal
      if (!signal || signal.aborted) return
      if (!silent) setChecking(true)
      try {
        const probe = await commerceApi<AccountProbe>('account?settings=1', { signal })
        if (signal.aborted) return
        setAccount(probe)
        setNeedsSignIn(false)
        if (probe.accountId) {
          migrateLegacyCooldown(probe.accountId)
          setCooldownScope(probe.accountId)
          setCooldown(readCooldownSeconds(probe.accountId))
        }

        if (probe.settings?.emailVerified) {
          pendingTokenRef.current = ''
          try {
            window.sessionStorage.removeItem(VERIFY_PENDING_TOKEN_KEY)
            window.sessionStorage.removeItem(VERIFY_PENDING_EMAIL_KEY)
          } catch {
            // Optional storage.
          }
          setVerified(true)
          setErrorMsg('')
          announceChange()
          window.setTimeout(() => {
            if (!signal.aborted) window.location.replace(targetDestination(lang))
          }, 900)
          return
        }

        const candidateToken = pendingTokenRef.current
        if (candidateToken) {
          const scope = `${probe.accountId}:${probe.scopeVersion}`
          try {
            await commerceApi('auth/verify-email', {
              form: { token: candidateToken },
              scope,
              session: probe.session,
              signal,
            })
            if (signal.aborted) return
            pendingTokenRef.current = ''
            try {
              window.sessionStorage.removeItem(VERIFY_PENDING_TOKEN_KEY)
              window.sessionStorage.removeItem(VERIFY_PENDING_EMAIL_KEY)
            } catch {
              // Optional storage.
            }
            setVerified(true)
            setErrorMsg('')
            announceChange()
            window.setTimeout(() => {
              if (!signal.aborted) window.location.replace(targetDestination(lang))
            }, 900)
          } catch (err) {
            if (signal.aborted) return
            const errCode = err instanceof Error ? err.message : ''
            const errStatus = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 0
            if (
              (errStatus >= 400 && errStatus < 500 && errStatus !== 429) ||
              errCode === 'invalid_link' ||
              errCode === 'invalid_token'
            ) {
              pendingTokenRef.current = ''
              try {
                window.sessionStorage.removeItem(VERIFY_PENDING_TOKEN_KEY)
              } catch {
                // Optional storage.
              }
            }
            setErrorMsg(resolveAuthErrorMessage(lang, err))
          }
        }
      } catch (err) {
        if (signal.aborted) return
        const code = err instanceof Error ? err.message : ''
        if (code === 'sign_in_required') {
          setAccount(null)
          setNeedsSignIn(true)
          if (pendingTokenRef.current) {
            try {
              window.sessionStorage.setItem(VERIFY_PENDING_TOKEN_KEY, pendingTokenRef.current)
            } catch {
              // Optional storage.
            }
          }
        } else if (!silent) {
          setErrorMsg(resolveAuthErrorMessage(lang, err))
        }
      } finally {
        if (!signal.aborted && !silent) setChecking(false)
      }
    },
    [targetDestination],
  )

  useEffect(() => {
    const initialLang = resolveInitialAuthLocale()
    setLanguage(initialLang)
    const url = new URL(window.location.href)
    const dest = destination(url.searchParams.get('returnTo'))
    returnToRef.current = dest === '/verify-email' ? '/account' : dest

    const hashToken = extractVerifyTokenAndScrubHash()
    let storedToken = ''
    let storedEmail = ''
    try {
      storedToken = window.sessionStorage.getItem(VERIFY_PENDING_TOKEN_KEY) ?? ''
      storedEmail = window.sessionStorage.getItem(VERIFY_PENDING_EMAIL_KEY) ?? ''
    } catch {
      // Optional storage.
    }
    const activeToken = hashToken || storedToken
    pendingTokenRef.current = activeToken
    if (hashToken) {
      try {
        window.sessionStorage.setItem(VERIFY_PENDING_TOKEN_KEY, hashToken)
      } catch {
        // Optional storage.
      }
    }
    if (storedEmail) setEmail(storedEmail)

    const controller = new AbortController()
    controllerRef.current = controller
    void checkAndConfirm(initialLang, false)

    const onHash = () => {
      const nextToken = extractVerifyTokenAndScrubHash()
      if (!nextToken) return
      pendingTokenRef.current = nextToken
      try {
        window.sessionStorage.setItem(VERIFY_PENDING_TOKEN_KEY, nextToken)
      } catch {
        // Optional storage.
      }
      setErrorMsg('')
      void checkAndConfirm(languageRef.current, false)
    }
    window.addEventListener('hashchange', onHash)
    return () => {
      window.removeEventListener('hashchange', onHash)
      controller.abort()
    }
  }, [checkAndConfirm])

  // Persistent 60s resend cooldown countdown
  useEffect(() => {
    if (cooldown <= 0 || !cooldownScope) return
    const timer = window.setInterval(() => {
      setCooldown(readCooldownSeconds(cooldownScope))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldown, cooldownScope])

  // Cross-tab auto-wakeup via focus, visibilitychange, and BroadcastChannel
  useEffect(() => {
    if (verified || needsSignIn) return
    const wakeup = () => {
      if (document.visibilityState === 'hidden') return
      void checkAndConfirm(language, true)
    }
    const unsub = onOtherTabChange(wakeup)
    window.addEventListener('focus', wakeup)
    document.addEventListener('visibilitychange', wakeup)
    return () => {
      unsub()
      window.removeEventListener('focus', wakeup)
      document.removeEventListener('visibilitychange', wakeup)
    }
  }, [verified, needsSignIn, language, checkAndConfirm])

  async function handleResend(event: FormEvent) {
    event.preventDefault()
    const signal = controllerRef.current?.signal
    if (busy || cooldown > 0 || !signal || !account) return
    setBusy(true)
    setErrorMsg('')
    setStatusMsg('')
    try {
      const scope = `${account.accountId}:${account.scopeVersion}`
      const res = await commerceApi<{ sent?: boolean; alreadyVerified?: boolean }>('auth/verify-email/request', {
        form: { email: email.trim(), purpose: 'verify_email', language },
        scope,
        session: account.session,
        signal,
      })
      if (res.alreadyVerified) {
        setVerified(true)
        announceChange()
        window.setTimeout(() => window.location.replace(targetDestination(language)), 600)
        return
      }
      writeCooldownSeconds(account.accountId, 60)
      setCooldownScope(account.accountId)
      setCooldown(60)
      setStatusMsg(words.verificationSent)
      try {
        window.sessionStorage.setItem(VERIFY_PENDING_EMAIL_KEY, email.trim())
      } catch {
        // Optional storage.
      }
    } catch (err) {
      if (!signal.aborted) {
        const retryAfter = (err as { retryAfter?: unknown })?.retryAfter
        if (typeof retryAfter === 'number' && Number.isFinite(retryAfter) && retryAfter > 0) {
          writeCooldownSeconds(account.accountId, Math.ceil(retryAfter))
          setCooldownScope(account.accountId)
          setCooldown(Math.ceil(retryAfter))
        }
        setErrorMsg(resolveAuthErrorMessage(language, err))
      }
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  return (
    <AuthShell
      language={language}
      onLanguageChange={handleLanguageChange}
      title={verified ? ui.verifyDoneTitle : ui.verifyTitle}
      subtitle={verified ? undefined : ui.verifySubtitle}
      footer={
        !verified && !needsSignIn ? (
          <a
            href={`/account?lang=${language}`}
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            {ui.enterAccount} →
          </a>
        ) : undefined
      }
    >
      {checking ? (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          <span>{copy.checking}</span>
        </div>
      ) : verified ? (
        <div className="space-y-5 text-center">
          <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-success/12 text-success-ink">
            <CheckCircle2 className="size-6" aria-hidden="true" />
          </div>
          <p className="text-sm text-muted-foreground" role="status">
            {ui.verifyDoneBody}
          </p>
          <Button
            type="button"
            size="lg"
            className="w-full"
            onClick={() => window.location.replace(targetDestination(language))}
          >
            {ui.enterAccount}
          </Button>
        </div>
      ) : needsSignIn ? (
        <div className="space-y-5 text-center">
          <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary-ink">
            <MailCheck className="size-6" aria-hidden="true" />
          </div>
          <p className="text-sm leading-relaxed text-muted-foreground">{ui.verifySignInNeeded}</p>
          <Button
            type="button"
            size="lg"
            className="w-full"
            onClick={() =>
              window.location.assign(`/sign-in?lang=${language}&returnTo=${encodeURIComponent('/verify-email')}`)
            }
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

          {statusMsg && (
            <div role="status" className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-success/30 bg-success/10 px-3 py-2.5 text-xs text-foreground">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success-ink" aria-hidden="true" />
              <span>{statusMsg}</span>
            </div>
          )}

          <div className="rounded-[var(--radius-sm)] border border-border/80 bg-muted/40 p-3.5 text-xs leading-relaxed text-muted-foreground">
            <p className="text-foreground">{ui.verifyPendingHint}</p>
            <p className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <RefreshCw className="size-3 animate-spin" aria-hidden="true" />
              <span>{ui.verifyAutoChecking}</span>
            </p>
          </div>

          <form onSubmit={event => void handleResend(event)} className="space-y-3.5">
            <div className="space-y-1.5">
              <label htmlFor="verify-email-input" className="block text-xs font-medium text-foreground">
                {copy.email}
              </label>
              <Input
                id="verify-email-input"
                type="email"
                required
                maxLength={254}
                autoComplete="email"
                value={email}
                onChange={event => setEmail(event.target.value)}
                placeholder="you@example.com"
              />
            </div>

            <Button type="submit" variant="outline" size="lg" className="w-full" disabled={busy || cooldown > 0}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              <span>
                {cooldown > 0
                  ? ui.verifyResendIn.replace('{seconds}', String(cooldown))
                  : words.resendVerification}
              </span>
            </Button>
          </form>
        </div>
      )}
    </AuthShell>
  )
}
