import { createFileRoute } from '@tanstack/react-router'
import { AlertCircle, ArrowLeft, ChevronRight, Loader2, Lock, MessageSquare, Plus } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { useAccountWorkspace } from '../commerce/account-context.tsx'
import { resolveAuthErrorMessage } from '../commerce/auth/auth-errors.ts'
import { settingsCopy } from '../commerce/settings-copy.ts'
import { getSupportCopy, type SupportCopy } from '../commerce/support-copy.ts'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card'
import { Input } from '../components/ui/input'
import { NativeSelect } from '../components/ui/native-select'
import { Textarea } from '../components/ui/textarea'
import { usePublicSiteConfig } from '../kernel/public-config-context'

export const Route = createFileRoute('/account/support')({ component: AccountSupportPage })

type TicketStatus = 'open' | 'pending' | 'resolved' | 'closed'
type TicketCategory = 'billing' | 'technical' | 'account' | 'other'

interface TicketSummary {
  id: string
  subject: string
  category: TicketCategory
  priority: 'low' | 'normal' | 'high' | 'urgent'
  status: TicketStatus
  messageCount: number
  createdAt: number
  updatedAt: number
  lastReplyAt: number | null
}

interface TicketMessage {
  id: string
  ticketId: string
  senderRole: 'user' | 'admin' | 'system'
  body: string
  createdAt: number
}

function readTicketParam(): string {
  if (typeof window === 'undefined') return ''
  const url = new URL(window.location.href)
  const fromQuery = url.searchParams.get('ticket')?.trim()
  if (fromQuery) return fromQuery
  return new URLSearchParams(url.hash.slice(1)).get('ticket')?.trim() ?? ''
}

function writeTicketParam(id: string | null) {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  if (id) url.searchParams.set('ticket', id)
  else url.searchParams.delete('ticket')
  if (url.hash.startsWith('#ticket=')) url.hash = ''
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
}

function statusVariant(status: TicketStatus): 'success' | 'warning' | 'secondary' | 'outline' {
  if (status === 'open') return 'success'
  if (status === 'pending') return 'warning'
  if (status === 'resolved') return 'secondary'
  return 'outline'
}

function formatTime(unixSeconds: number, language: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(unixSeconds * 1000))
}

function AccountSupportPage() {
  const { language, readOnlyViewAs, request, setSupportOpenCount } = useAccountWorkspace()
  const site = usePublicSiteConfig()
  const w: SupportCopy = getSupportCopy(language)
  const words = settingsCopy[language]

  const [tickets, setTickets] = useState<TicketSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<{ ticket: TicketSummary; messages: TicketMessage[] } | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)

  const [composing, setComposing] = useState(false)
  const [subject, setSubject] = useState('')
  const [category, setCategory] = useState<TicketCategory>('other')
  const [body, setBody] = useState('')
  const [replyText, setReplyText] = useState('')

  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')

  const loadList = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await request<{ items?: TicketSummary[] }>('tickets', signal ? { signal } : {})
      const items = res.items ?? []
      setTickets(items)
      setSupportOpenCount(items.filter(item => item.status === 'open').length)
      setLoadError(false)
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [request, setSupportOpenCount])

  const loadDetail = useCallback(async (id: string, signal?: AbortSignal) => {
    setDetailLoading(true)
    setErrorMsg('')
    try {
      const result = await request<{ ticket: TicketSummary; messages: TicketMessage[] }>(
        `tickets/${encodeURIComponent(id)}`,
        signal ? { signal } : {},
      )
      setDetail(result)
      setSelectedId(id)
      setComposing(false)
      writeTicketParam(id)
    } catch (err) {
      if (signal?.aborted) return
      setErrorMsg(resolveAuthErrorMessage(language, err))
      setDetail(null)
    } finally {
      if (!signal?.aborted) setDetailLoading(false)
    }
  }, [language, request])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void loadList(controller.signal)
    const initialId = readTicketParam()
    if (initialId) void loadDetail(initialId, controller.signal)

    const onNavigate = () => {
      const id = readTicketParam()
      if (id) void loadDetail(id, controller.signal)
      else {
        setSelectedId(null)
        setDetail(null)
      }
    }
    window.addEventListener('popstate', onNavigate)
    window.addEventListener('hashchange', onNavigate)
    return () => {
      controller.abort()
      window.removeEventListener('popstate', onNavigate)
      window.removeEventListener('hashchange', onNavigate)
    }
  }, [loadList, loadDetail])

  function openNewForm() {
    setSelectedId(null)
    setDetail(null)
    setComposing(true)
    setErrorMsg('')
    writeTicketParam(null)
  }

  async function handleCreate(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setErrorMsg('')
    try {
      const created = await request<{ ticketId: string }>('tickets', {
        form: { subject: subject.trim(), body: body.trim(), category, language },
      })
      setSubject('')
      setBody('')
      setCategory('other')
      setComposing(false)
      toast.success(w.title)
      await loadList()
      if (created?.ticketId) await loadDetail(created.ticketId)
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setBusy(false)
    }
  }

  async function handleReply(event: FormEvent) {
    event.preventDefault()
    if (busy || !detail || !replyText.trim()) return
    setBusy(true)
    setErrorMsg('')
    try {
      await request(`tickets/${encodeURIComponent(detail.ticket.id)}/messages`, {
        form: { body: replyText.trim() },
      })
      setReplyText('')
      await loadDetail(detail.ticket.id)
      await loadList()
    } catch (err) {
      setErrorMsg(resolveAuthErrorMessage(language, err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground">
            {w.title}
          </h1>
          <p className="text-sm text-muted-foreground">{w.subtitle}</p>
        </div>
        {!composing && (
          <Button
            type="button"
            disabled={readOnlyViewAs}
            title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
            onClick={openNewForm}
            className="gap-1.5"
          >
            {readOnlyViewAs ? <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
            <span>{w.newTicket}</span>
          </Button>
        )}
      </div>

      {errorMsg && (
        <div role="alert" className="flex items-center gap-2 rounded-[var(--radius-card)] border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive-ink">
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {composing ? (
        <Card>
          <CardHeader>
            <CardTitle>{w.newTicket}</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={event => void handleCreate(event)} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="ticket-subject" className="block text-xs font-medium text-foreground">{w.subject}</label>
                <Input
                  id="ticket-subject"
                  value={subject}
                  minLength={3}
                  maxLength={140}
                  required
                  placeholder={w.subjectPlaceholder}
                  onChange={event => setSubject(event.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="ticket-category" className="block text-xs font-medium text-foreground">{w.category}</label>
                <NativeSelect
                  id="ticket-category"
                  value={category}
                  onChange={event => setCategory(event.target.value as TicketCategory)}
                >
                  {(['billing', 'technical', 'account', 'other'] as const).map(key => (
                    <option key={key} value={key}>{w.categories[key]}</option>
                  ))}
                </NativeSelect>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="ticket-body" className="block text-xs font-medium text-foreground">{w.message}</label>
                <Textarea
                  id="ticket-body"
                  value={body}
                  minLength={5}
                  maxLength={4000}
                  required
                  rows={6}
                  placeholder={w.messagePlaceholder}
                  onChange={event => setBody(event.target.value)}
                />
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="submit"
                  disabled={busy || subject.trim().length < 3 || body.trim().length < 5 || readOnlyViewAs}
                  title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
                >
                  {busy ? (
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  ) : readOnlyViewAs ? (
                    <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                  ) : null}
                  <span>{busy ? w.submitting : w.submit}</span>
                </Button>
                <Button type="button" variant="outline" disabled={busy} onClick={() => setComposing(false)}>
                  {w.cancel}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : detail ? (
        <Card>
          <CardHeader className="space-y-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-fit gap-1.5 px-0 text-muted-foreground"
              onClick={() => {
                setDetail(null)
                setSelectedId(null)
                setErrorMsg('')
                writeTicketParam(null)
              }}
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              <span>{w.backToList}</span>
            </Button>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-lg">{detail.ticket.subject}</CardTitle>
              <Badge variant={statusVariant(detail.ticket.status)}>{w.statuses[detail.ticket.status]}</Badge>
            </div>
            <CardDescription>
              {w.categories[detail.ticket.category]} · {w.createdLabel} {formatTime(detail.ticket.createdAt, language)}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-3">
              {detail.messages.map(msg => {
                const fromUser = msg.senderRole === 'user'
                return (
                  <div
                    key={msg.id}
                    className={`rounded-[var(--radius-card)] border px-4 py-3 ${
                      fromUser ? 'border-border bg-muted/30' : 'border-primary/20 bg-primary/5'
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{fromUser ? w.you : w.supportTeam}</span>
                      <span className="tabular-nums">{formatTime(msg.createdAt, language)}</span>
                    </div>
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">{msg.body}</p>
                  </div>
                )
              })}
            </div>

            {detail.ticket.status === 'closed' ? (
              <p className="rounded-[var(--radius-card)] bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
                {w.closedNotice}
              </p>
            ) : (
              <form onSubmit={event => void handleReply(event)} className="space-y-3 border-t border-border pt-4">
                <Textarea
                  value={replyText}
                  maxLength={4000}
                  required
                  rows={4}
                  placeholder={w.replyPlaceholder}
                  aria-label={w.message}
                  onChange={event => setReplyText(event.target.value)}
                />
                <Button
                  type="submit"
                  disabled={busy || !replyText.trim() || readOnlyViewAs}
                  title={readOnlyViewAs ? words.viewAsReadOnlyTooltip : undefined}
                >
                  {busy ? (
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  ) : readOnlyViewAs ? (
                    <Lock className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                  ) : null}
                  <span>{busy ? w.sending : w.reply}</span>
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="py-6">
            {loading ? (
              <div className="flex justify-center py-8 text-muted-foreground">
                <Loader2 className="size-5 animate-spin" aria-hidden="true" />
              </div>
            ) : loadError ? (
              <div className="space-y-3 py-4 text-center text-sm text-muted-foreground">
                <p>{w.unavailable}</p>
                {site.supportEmail && (
                  <p>
                    {w.contactEmailPrefix}{' '}
                    <a className="font-medium text-foreground underline" href={`mailto:${site.supportEmail}`}>
                      {site.supportEmail}
                    </a>
                  </p>
                )}
              </div>
            ) : tickets.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{w.empty}</p>
            ) : (
              <ul className="divide-y divide-border/70">
                {tickets.map(ticket => (
                  <li key={ticket.id} className="py-3 first:pt-0 last:pb-0">
                    <button
                      type="button"
                      onClick={() => void loadDetail(ticket.id)}
                      aria-current={selectedId === ticket.id ? 'true' : undefined}
                      className="flex w-full items-center justify-between gap-3 rounded-[var(--radius-card)] px-3 py-3 text-left transition-colors hover:bg-accent/50"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <MessageSquare className="size-3.5 text-muted-foreground" aria-hidden="true" />
                          <span className="truncate font-medium text-foreground">{ticket.subject}</span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {w.categories[ticket.category]} · {formatTime(ticket.updatedAt, language)}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <Badge variant={statusVariant(ticket.status)}>{w.statuses[ticket.status]}</Badge>
                        <ChevronRight className="size-4 text-muted-foreground/60" aria-hidden="true" />
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
      {detailLoading && <p role="status" className="sr-only">{w.viewTicket}…</p>}
    </div>
  )
}
