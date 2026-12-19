import {
  Activity,
  ArrowDownUp,
  ArrowUpRight,
  Coins,
  CreditCard,
  LifeBuoy,
  Loader2,
  RotateCcw,
  Shield,
  Sparkles,
  Ticket,
  UserPlus,
} from 'lucide-react'
import type { ComponentType } from 'react'
import { translateStatus, translateTimelineKind, translateTimelineTitle } from '../../admin/ui/labels'
import { useAdminLocale, type AdminLocale } from '../../admin/ui/i18n'
import { cn } from '../../lib/cn'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { EmptyState } from './EmptyState'

export interface TimelineViewItem {
  readonly id: string
  readonly kind: string
  readonly atMs: number
  readonly title: string
  readonly subtitle?: string
  readonly status?: string
  readonly href?: string
}

export interface TimelineProps {
  readonly items: readonly TimelineViewItem[]
  readonly availableKinds?: readonly string[]
  readonly selectedKinds?: readonly string[]
  readonly onToggleKind?: (kind: string) => void
  readonly onClearKinds?: () => void
  readonly direction?: 'desc' | 'asc'
  readonly onToggleDirection?: () => void
  readonly hasMore?: boolean
  readonly isLoadingMore?: boolean
  readonly onLoadMore?: () => void
  readonly onNavigate?: (href: string) => void
  readonly className?: string
}

interface KindStyle {
  readonly dotClass: string
  readonly badgeVariant: 'success' | 'destructive' | 'warning' | 'info' | 'secondary' | 'outline'
  readonly Icon: ComponentType<{ className?: string }>
}

/** Zero-purple semantic event styling for instant chronological scanning. */
function resolveKindStyle(kind: string): KindStyle {
  if (['order_paid', 'subscription_started', 'credits_granted', 'redeem_applied', 'media_job_succeeded', 'signup_bonus_granted', 'dispute_won'].includes(kind)) {
    return {
      dotClass: 'bg-success text-success-foreground ring-background',
      badgeVariant: 'success',
      Icon: kind === 'redeem_applied' ? Ticket : kind.startsWith('media') ? Sparkles : CreditCard,
    }
  }
  if (['order_refunded', 'order_failed', 'media_job_failed', 'credits_reclaimed', 'redeem_revoked', 'view_as_write_blocked', 'dispute_lost'].includes(kind)) {
    return {
      dotClass: 'bg-destructive text-destructive-foreground ring-background',
      badgeVariant: 'destructive',
      Icon: RotateCcw,
    }
  }
  if (['support_ticket', 'ticket_created', 'ticket_replied', 'view_as_started', 'dispute_opened'].includes(kind)) {
    return {
      dotClass: 'bg-warning text-warning-foreground ring-background',
      badgeVariant: 'warning',
      Icon: kind.startsWith('view_as') || kind.startsWith('dispute') ? Shield : LifeBuoy,
    }
  }
  if (['credit_adjust', 'credits_adjusted', 'credits_spent', 'order_created'].includes(kind)) {
    return {
      dotClass: 'bg-warning text-warning-foreground ring-background',
      badgeVariant: 'warning',
      Icon: Coins,
    }
  }
  if (['user_signup', 'user_registered'].includes(kind)) {
    return {
      dotClass: 'bg-info text-info-foreground ring-background',
      badgeVariant: 'info',
      Icon: UserPlus,
    }
  }
  if (kind === 'media_job' || kind.startsWith('media_job_') || kind === 'subscription_updated') {
    return {
      dotClass: 'bg-info text-info-foreground ring-background',
      badgeVariant: 'info',
      Icon: kind.startsWith('media') ? Sparkles : Activity,
    }
  }
  if (kind === 'admin_audit') {
    return {
      dotClass: 'bg-foreground/75 text-background ring-background',
      badgeVariant: 'secondary',
      Icon: Shield,
    }
  }
  return {
    dotClass: 'bg-muted-foreground/70 text-background ring-background',
    badgeVariant: 'outline',
    Icon: Activity,
  }
}

function safeInternalPath(href?: string): string | null {
  if (!href) return null
  if (!href.startsWith('/') || href.startsWith('//') || href.includes('\\')) return null
  return href
}

function formatTime(atMs: number, locale: AdminLocale): string {
  try {
    return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
      month: locale === 'zh' ? '2-digit' : 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: locale !== 'zh',
    }).format(new Date(atMs))
  } catch {
    return new Date(atMs).toISOString().slice(0, 16).replace('T', ' ')
  }
}

export function Timeline({
  items,
  availableKinds = [],
  selectedKinds = [],
  onToggleKind,
  onClearKinds,
  direction = 'desc',
  onToggleDirection,
  hasMore = false,
  isLoadingMore = false,
  onLoadMore,
  onNavigate,
  className,
}: TimelineProps) {
  const { locale, t } = useAdminLocale()

  return (
    <div data-slot="timeline" className={cn('space-y-4', className)}>
      {(availableKinds.length > 0 || onToggleDirection) ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {availableKinds.length > 0 && onClearKinds ? (
              <button
                type="button"
                aria-pressed={selectedKinds.length === 0}
                onClick={onClearKinds}
                className={cn(
                  'inline-flex h-7 max-sm:min-h-9 items-center rounded-[var(--radius-button)] px-2.5 text-xs font-medium transition-colors',
                  selectedKinds.length === 0
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted text-muted-foreground hover:text-foreground',
                )}
              >
                {t('common.all')}
              </button>
            ) : null}
            {availableKinds.map(kind => {
              const active = selectedKinds.includes(kind)
              return (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onToggleKind?.(kind)}
                  className={cn(
                    'inline-flex h-7 max-sm:min-h-9 items-center rounded-[var(--radius-button)] px-2.5 text-xs font-medium transition-colors',
                    active
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted text-muted-foreground hover:text-foreground',
                  )}
                >
                  {translateTimelineKind(kind, locale)}
                </button>
              )
            })}
          </div>
          {onToggleDirection ? (
            <Button type="button" variant="outline" size="sm" className="h-7 max-sm:min-h-9 gap-1.5 text-xs" onClick={onToggleDirection}>
              <ArrowDownUp className="size-3.5" aria-hidden="true" />
              {direction === 'desc' ? t('common.newestFirst') : t('common.oldestFirst')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {items.length === 0 ? (
        <EmptyState title={t('common.noTimeline')} description={t('common.noTimelineDesc')} />
      ) : (
        <ol className="relative space-y-2.5 border-l border-border/80 pl-6">
          {items.map(item => {
            const href = safeInternalPath(item.href)
            const style = resolveKindStyle(item.kind)
            const KindIcon = style.Icon
            const content = (
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-foreground">
                      {translateTimelineTitle(item.title, item.kind, locale)}
                    </span>
                    <Badge variant={style.badgeVariant} className={cn('text-[10px]', locale === 'en' && 'uppercase')}>
                      {translateTimelineKind(item.kind, locale)}
                    </Badge>
                    {item.status ? (
                      <Badge variant="secondary" className="text-[10px]">
                        {translateStatus(item.status, locale)}
                      </Badge>
                    ) : null}
                  </div>
                  {item.subtitle ? <p className="text-xs text-muted-foreground">{item.subtitle}</p> : null}
                </div>
                <div className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums">
                  <span>{formatTime(item.atMs, locale)}</span>
                  {href ? <ArrowUpRight className="size-3.5" aria-hidden="true" /> : null}
                </div>
              </div>
            )

            return (
              <li key={item.id} className="relative">
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute top-3 -left-[34px] flex size-5 items-center justify-center rounded-full ring-4',
                    style.dotClass,
                  )}
                >
                  <KindIcon className="size-2.5" />
                </span>
                {href && onNavigate ? (
                  <button
                    type="button"
                    onClick={() => onNavigate(href)}
                    className="w-full rounded-[var(--radius-card)] bg-card p-3.5 text-left ring-1 ring-foreground/8 transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {content}
                  </button>
                ) : (
                  <div className="rounded-[var(--radius-card)] bg-card p-3.5 ring-1 ring-foreground/8">{content}</div>
                )}
              </li>
            )
          })}
        </ol>
      )}

      {hasMore && onLoadMore ? (
        <div className="flex justify-center pt-1">
          <Button type="button" variant="outline" size="sm" onClick={onLoadMore} disabled={isLoadingMore}>
            {isLoadingMore ? (
              <>
                <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />
                {t('common.updating')}
              </>
            ) : (
              t('common.loadMore')
            )}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
