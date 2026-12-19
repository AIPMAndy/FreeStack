import { createFileRoute } from '@tanstack/react-router'
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  Laptop,
  Loader2,
  Lock,
  Shield,
  Trash2,
} from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { isBlockingSubscription, useAccountWorkspace } from '../commerce/account-context.tsx'
import { getAuthCopy, isStrongPassword, passwordRuleState } from '../commerce/auth/auth-copy.ts'
import { resolveAuthErrorMessage } from '../commerce/auth/auth-errors.ts'
import { messages } from '../commerce/messages.ts'
import { settingsCopy } from '../commerce/settings-copy.ts'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card'
import { Input } from '../components/ui/input'

export const Route = createFileRoute('/account/security')({ component: AccountSecurityPage })

function AccountSecurityPage() {
  const {
    language,
    service,
    dashboard,
    local,
    readOnlyViewAs,
    request,
    logout,
    notifyChanged,
    openPortal,
    productName,
    updateSettingsLocal,
  } = useAccountWorkspace()
  const copy = messages[language]
  const words = settingsCopy[language]
  const ui = getAuthCopy(language)
  const { space, billing } = dashboard
  const settings = space.settings

  const [hasPassword, setHasPassword] = useState(Boolean(settings?.hasPassword))
  const [sessions, setSessions] = useState(settings?.sessions ?? [])
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [linkEmail, setLinkEmail] = useState('')
  const [deleteConfirm, setDeleteConfirm] = useState('')

  const [busyAction, setBusyAction] = useState('')
  const [statusMsg, setStatusMsg] = useState('')
  const [errorMsg, setErrorMsg] = useState('')

  useEffect(() => {
    setHasPassword(Boolean(settings?.hasPassword))
    setSessions(settings?.sessions ?? [])
  }, [settings?.hasPassword, settings?.sessions])

  if (!settings) {
    return (
      <div className="text-sm text-muted-foreground">{copy.unavailable}</div>
    )
  }

  const blockingSubs =
    settings.blockingSubscriptions ??
    (space.kind === 'personal' ? billing.orders.filter(isBlockingSubscription) : [])
  const hasTeams = space.accounts.some(acct => acct.kind === 'team')
  const hasBlockingSubs = blockingSubs.length > 0

  const rules = passwordRuleState(newPassword)
  const strong = isStrongPassword(newPassword)

  async function handleChangePassword(event: FormEvent) {
    event.preventDefault()
    if (busyAction || !strong) return
    setBusyAction('password')
    setErrorMsg('')
    setStatusMsg('')
    try {
      await request('auth/password/change', {
        form: {
          currentPassword: currentPassword || undefined,
          newPassword,
        },
      })
      setCurrentPassword('')
      setNewPassword('')
      setHasPassword(true)
      updateSettingsLocal(prev => ({ ...prev, hasPassword: true }))
      setStatusMsg(ui.passwordUpdated)
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setBusyAction('')
    }
  }

  async function handleLinkGoogle(event: FormEvent) {
    event.preventDefault()
    if (busyAction) return
    setBusyAction('link-google')
    setErrorMsg('')
    setStatusMsg('')
    try {
      const res = await request<{ url: string }>('auth/google/link', {
        form: { email: linkEmail.trim(), language },
      })
      if (res.url) window.location.assign(res.url)
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setBusyAction('')
    }
  }

  async function handleRevokeSession(sessionId: string) {
    if (busyAction) return
    setBusyAction(`revoke-${sessionId}`)
    setErrorMsg('')
    setStatusMsg('')
    try {
      await request('revoke-session', { form: { id: sessionId } })
      setSessions(list => list.filter(row => row.id !== sessionId))
      updateSettingsLocal(prev => ({
        ...prev,
        sessions: prev.sessions.filter(row => row.id !== sessionId),
      }))
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setBusyAction('')
    }
  }

  async function handleDeleteAccount(event: FormEvent) {
    event.preventDefault()
    if (busyAction || deleteConfirm !== 'DELETE' || hasTeams || hasBlockingSubs) return
    setBusyAction('delete')
    setErrorMsg('')
    try {
      await request('account/delete', { form: { confirm: deleteConfirm } })
      setDeleteConfirm('')
      await notifyChanged()
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
      setBusyAction('')
    }
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground">
          {ui.navSecurity}
        </h1>
        <p className="text-sm text-muted-foreground">{ui.securitySubtitle}</p>
      </div>

      {statusMsg && (
        <div role="status" className="flex items-center gap-2 rounded-[var(--radius-card)] border border-success/30 bg-success/10 px-4 py-3 text-xs text-foreground">
          <CheckCircle2 className="size-4 text-success-ink" aria-hidden="true" />
          <span>{statusMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="flex items-center gap-2 rounded-[var(--radius-card)] border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive-ink">
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Sign-in Method & OAuth Linking */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>{words.method}</CardTitle>
            <CardDescription>
              {settings.method === 'google' ? 'Google' : copy[settings.method]}
              {settings.linkedGoogle ? ` · ${words.googleLinked}` : ''}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant={settings.emailVerified ? 'success' : 'warning'}>
              {settings.emailVerified ? ui.emailVerifiedBadge : ui.emailUnverifiedBadge}
            </Badge>
            <Button type="button" variant="outline" size="sm" onClick={() => void logout()}>
              {words.switchUser}
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {settings.method === 'google' && (
            <div className="flex items-start gap-3 rounded-[var(--radius-sm)] border border-border bg-muted/35 p-3.5 text-xs leading-relaxed">
              <Shield className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden="true" />
              <div className="space-y-1">
                <div className="font-medium text-foreground">{ui.oauthNoPasswordTitle}</div>
                <p className="text-muted-foreground">{ui.oauthNoPasswordBody}</p>
              </div>
            </div>
          )}

          {service.canGoogle && settings.method === 'email' && !settings.linkedGoogle && (
            settings.emailVerified ? (
              <form onSubmit={event => void handleLinkGoogle(event)} className="flex flex-wrap items-end gap-3 pt-1">
                <div className="min-w-56 flex-1 space-y-1.5">
                  <label htmlFor="link-google-email" className="block text-xs font-medium text-foreground">
                    {words.linkGoogle}
                  </label>
                  <Input
                    id="link-google-email"
                    type="email"
                    required
                    placeholder={copy.email}
                    value={linkEmail}
                    onChange={event => setLinkEmail(event.target.value)}
                  />
                </div>
                <Button
                  type="submit"
                  variant="outline"
                  disabled={busyAction === 'link-google' || readOnlyViewAs}
                  title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
                >
                  {busyAction === 'link-google' ? (
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  ) : readOnlyViewAs ? (
                    <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                  ) : null}
                  <span>{words.linkGoogle}</span>
                </Button>
              </form>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border border-border bg-muted/35 px-3.5 py-2.5 text-xs text-muted-foreground">
                <span>{words.linkEmailUnverified}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => window.location.assign(`/verify-email?lang=${language}`)}
                >
                  {ui.verifyNow}
                </Button>
              </div>
            )
          )}
        </CardContent>
      </Card>

      {/* Password Management (for email accounts when password auth enabled) */}
      {service.canPassword && settings.method === 'email' && (
        <Card>
          <CardHeader>
            <CardTitle>{hasPassword ? words.changePassword : ui.setPasswordCta}</CardTitle>
            <CardDescription>{ui.resetSubtitle}</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={event => void handleChangePassword(event)} className="max-w-md space-y-4">
              {hasPassword && (
                <div className="space-y-1.5">
                  <label htmlFor="current-password" className="block text-xs font-medium text-foreground">
                    {words.currentPassword}
                  </label>
                  <Input
                    id="current-password"
                    type="password"
                    required
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={event => setCurrentPassword(event.target.value)}
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="new-password" className="block text-xs font-medium text-foreground">
                  {words.newPassword}
                </label>
                <Input
                  id="new-password"
                  type="password"
                  required
                  minLength={10}
                  maxLength={128}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={event => setNewPassword(event.target.value)}
                />
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {[
                    { ok: rules.length, label: ui.ruleLength },
                    { ok: rules.letter, label: ui.ruleLetter },
                    { ok: rules.number, label: ui.ruleNumber },
                  ].map(item => (
                    <span
                      key={item.label}
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        item.ok ? 'bg-success/12 text-success-ink' : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      <Check className={`size-3 ${item.ok ? 'opacity-100' : 'opacity-35'}`} aria-hidden="true" />
                      <span>{item.label}</span>
                    </span>
                  ))}
                </div>
              </div>

              <Button
                type="submit"
                disabled={busyAction === 'password' || !strong || readOnlyViewAs}
                title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
              >
                {busyAction === 'password' ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : readOnlyViewAs ? (
                  <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                ) : null}
                <span>{hasPassword ? words.changePassword : ui.setPasswordCta}</span>
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Active Sessions */}
      <Card>
        <CardHeader>
          <CardTitle>{words.sessions}</CardTitle>
          <CardDescription>{sessions.length}</CardDescription>
        </CardHeader>
        <CardContent className="divide-y divide-border/70">
          {sessions.map(session => (
            <div key={session.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-0 last:pb-0">
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <Laptop className="size-4" aria-hidden="true" />
                </span>
                <div className="space-y-0.5 text-sm">
                  <div className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                    <span>{session.browser || words.browser}</span>
                    {session.current && <Badge variant="success">{words.current}</Badge>}
                  </div>
                  <div className="text-xs text-muted-foreground tabular-nums">
                    {session.started ? `${new Date(session.started * 1000).toLocaleString(language)} · ` : ''}
                    {words.expires} {new Date(session.expires * 1000).toLocaleDateString(language)}
                  </div>
                </div>
              </div>
              {!session.current && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={Boolean(busyAction) || readOnlyViewAs}
                  title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
                  onClick={() => void handleRevokeSession(session.id)}
                >
                  {busyAction === `revoke-${session.id}` ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : readOnlyViewAs ? (
                    <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                  ) : null}
                  <span>{words.revoke}</span>
                </Button>
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      {/* GDPR Self-Service Account Deletion */}
      {!local && (
        <Card className="border-destructive/30">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-destructive-ink">
              <Trash2 className="size-4" aria-hidden="true" />
              <span>{words.deleteAccount}</span>
            </CardTitle>
            <CardDescription>{words.deleteAccountHint}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {hasTeams && (
              <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs text-foreground">
                <AlertTriangle className="size-4 shrink-0 text-warning-ink" aria-hidden="true" />
                <span>{words.deleteTeamFirst}</span>
              </div>
            )}

            {hasBlockingSubs && (
              <div className="space-y-2.5 rounded-[var(--radius-sm)] border border-destructive/25 bg-destructive/5 p-3.5 text-xs">
                <p className="font-medium text-foreground">{words.deleteActiveSubs}</p>
                {blockingSubs.map(order => (
                  <div key={order.id} className="flex flex-wrap items-center justify-between gap-2 rounded bg-card px-3 py-2">
                    <div>
                      <strong className="text-foreground">{productName(order.sku)}</strong> ·{' '}
                      <code className="font-mono text-[11px] text-muted-foreground">{order.id.slice(0, 8)}</code>
                    </div>
                    {space.kind === 'personal' && order.canManage && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={Boolean(busyAction) || readOnlyViewAs}
                        title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
                        onClick={() => void openPortal(order.id)}
                      >
                        {readOnlyViewAs ? <Lock className="size-3 shrink-0 opacity-75" aria-hidden="true" /> : null}
                        <span>{copy.manage}</span>
                        <ExternalLink className="size-3" aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}

            <form onSubmit={event => void handleDeleteAccount(event)} className="flex flex-wrap items-center gap-3">
              <Input
                value={deleteConfirm}
                maxLength={16}
                placeholder={words.deleteConfirmPlaceholder}
                required
                className="max-w-52"
                onChange={event => setDeleteConfirm(event.target.value)}
              />
              <Button
                type="submit"
                variant="destructive"
                disabled={busyAction === 'delete' || deleteConfirm !== 'DELETE' || hasTeams || hasBlockingSubs || readOnlyViewAs}
                title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
              >
                {busyAction === 'delete' ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : readOnlyViewAs ? (
                  <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                ) : null}
                <span>{words.deleteAccount}</span>
              </Button>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
