import { createFileRoute } from '@tanstack/react-router'
import { AlertCircle, Check, CheckCircle2, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { getAuthCopy, isStrongPassword, passwordRuleState } from '../commerce/auth/auth-copy.ts'
import { resolveAuthErrorMessage } from '../commerce/auth/auth-errors.ts'
import { AuthShell, persistAuthLocale, resolveInitialAuthLocale } from '../commerce/auth/AuthShell.tsx'
import { commerceApi } from '../commerce/auth/client.ts'
import type { locale } from '../commerce/messages.ts'
import { destination } from '../commerce/return.ts'
import { settingsCopy } from '../commerce/settings-copy.ts'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'

export const Route = createFileRoute('/reset-password')({ head: () => ({ meta: [{ name: 'robots', content: 'noindex, nofollow' }] }), component: ResetPasswordPage })

type Language = ReturnType<typeof locale>

function extractResetTokenAndScrubHash(): string {
  if (typeof window === 'undefined') return ''
  const url = new URL(window.location.href)
  const params = new URLSearchParams(url.hash.slice(1))
  const hashToken = params.get('reset')?.trim() ?? ''
  const token = hashToken || (url.searchParams.get('token')?.trim() ?? '')
  if (token) {
    url.hash = ''
    url.searchParams.delete('token')
    url.searchParams.delete('reset')
    window.history.replaceState(window.history.state, '', url.pathname + url.search)
  }
  return token
}

function ResetPasswordPage() {
  const [language, setLanguage] = useState<Language>('en')
  const [token, setToken] = useState('')
  const [returnTo, setReturnTo] = useState('/account')
  const [ready, setReady] = useState(false)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')

  const controllerRef = useRef<AbortController | null>(null)
  const words = settingsCopy[language]
  const ui = getAuthCopy(language)

  function handleLanguageChange(next: Language) {
    setLanguage(next)
    persistAuthLocale(next)
  }

  useEffect(() => {
    setLanguage(resolveInitialAuthLocale())
    setReturnTo(destination(new URL(window.location.href).searchParams.get('returnTo')))
    const initial = extractResetTokenAndScrubHash()
    if (initial) setToken(initial)
    setReady(true)

    const controller = new AbortController()
    controllerRef.current = controller

    const onHash = () => {
      const nextToken = extractResetTokenAndScrubHash()
      if (nextToken) {
        setToken(nextToken)
        setDone(false)
        setErrorMsg('')
      }
    }
    window.addEventListener('hashchange', onHash)
    return () => {
      window.removeEventListener('hashchange', onHash)
      controller.abort()
    }
  }, [])

  const rules = passwordRuleState(password)
  const strong = isStrongPassword(password)
  const matches = confirm.length > 0 && password === confirm

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const signal = controllerRef.current?.signal
    if (busy || !signal || !token) return
    if (!strong) {
      setErrorMsg(resolveAuthErrorMessage(language, 'weak_password'))
      return
    }
    if (password !== confirm) {
      setErrorMsg(ui.passwordsMismatch)
      return
    }
    setBusy(true)
    setErrorMsg('')
    try {
      await commerceApi('auth/password/reset', {
        form: { token, password },
        signal,
      })
      setToken('')
      setPassword('')
      setConfirm('')
      setDone(true)
    } catch (err) {
      if (!signal.aborted) setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  const signInHref = `/sign-in?lang=${language}${returnTo !== '/account' ? `&returnTo=${encodeURIComponent(returnTo)}` : ''}`

  return (
    <AuthShell
      language={language}
      onLanguageChange={handleLanguageChange}
      title={done ? ui.resetSuccessTitle : !token && ready ? ui.invalidResetTitle : ui.resetTitle}
      subtitle={done || (!token && ready) ? undefined : ui.resetSubtitle}
      footer={
        <a
          href={signInHref}
          className="font-medium text-foreground underline-offset-4 hover:underline"
        >
          ← {ui.backToSignIn}
        </a>
      }
    >
      {!ready ? null : done ? (
        <div className="space-y-5 text-center">
          <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-success/12 text-success-ink">
            <CheckCircle2 className="size-6" aria-hidden="true" />
          </div>
          <p className="text-sm leading-relaxed text-muted-foreground" role="status">
            {ui.resetSuccessBody}
          </p>
          <Button
            type="button"
            size="lg"
            className="w-full"
            onClick={() => window.location.assign(signInHref)}
          >
            {ui.goToSignIn}
          </Button>
        </div>
      ) : !token ? (
        <div className="space-y-4 text-center">
          <div className="mx-auto flex size-11 items-center justify-center rounded-full bg-destructive/10 text-destructive-ink">
            <AlertCircle className="size-5" aria-hidden="true" />
          </div>
          <p className="text-sm leading-relaxed text-muted-foreground">{ui.invalidResetBody}</p>
          <Button
            type="button"
            className="w-full"
            onClick={() => window.location.assign(`/forgot-password?lang=${language}`)}
          >
            {ui.requestNewReset}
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
            <label htmlFor="reset-password" className="block text-xs font-medium text-foreground">
              {words.newPassword}
            </label>
            <Input
              id="reset-password"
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
            <label htmlFor="reset-confirm" className="block text-xs font-medium text-foreground">
              {ui.confirmPassword}
            </label>
            <Input
              id="reset-confirm"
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

          <Button type="submit" size="lg" className="w-full" disabled={busy || !strong || !matches}>
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
            <span>{words.resetPassword}</span>
          </Button>
        </form>
      )}
    </AuthShell>
  )
}
