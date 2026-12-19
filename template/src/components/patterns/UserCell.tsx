import { avatarInitials, avatarToneClass } from '../../lib/avatar'
import { cn } from '../../lib/cn'
import { Badge } from '../ui/badge'
import { CopyButton } from './CopyButton'
import { useAdminLocale } from '../../admin/ui/i18n'

export { avatarInitials, avatarToneClass }

export interface UserCellProps {
  readonly userId: string | null | undefined
  readonly displayName?: string | null
  readonly subtitle?: string | null
  readonly status?: 'active' | 'banned' | 'deleted'
  readonly onOpen?: (userId: string) => void
  readonly className?: string
}

function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id
}

export function UserCell({ userId, displayName, subtitle, status, onOpen, className }: UserCellProps) {
  const { t } = useAdminLocale()
  if (!userId) {
    return <span className="text-xs text-muted-foreground">—</span>
  }
  const initials = avatarInitials(displayName, userId)
  const label = displayName?.trim() || shortId(userId)
  const profileHref = `/admin/users/${encodeURIComponent(userId)}`

  return (
    <div className={cn('flex min-w-0 items-center gap-2.5', className)}>
      <div
        aria-hidden="true"
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold tracking-tight ring-1 ring-inset',
          avatarToneClass(userId),
        )}
      >
        {initials}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {onOpen ? (
            <a
              href={profileHref}
              onClick={event => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
                  return
                }
                event.preventDefault()
                event.stopPropagation()
                onOpen(userId)
              }}
              className="truncate rounded-xs text-left text-sm font-medium text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {label}
            </a>
          ) : (
            <span className="truncate text-sm font-medium text-foreground">{label}</span>
          )}
          {status === 'banned' ? (
            <Badge variant="destructive" className="h-4.5 px-1.5 text-[10px]">
              {t('common.banned')}
            </Badge>
          ) : status === 'deleted' ? (
            <Badge variant="outline" className="h-4.5 px-1.5 text-[10px]">
              {t('common.deleted')}
            </Badge>
          ) : null}
        </div>
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <span className="truncate font-mono">{subtitle ?? shortId(userId)}</span>
          <CopyButton value={userId} label={`${t('common.copy')} ${userId}`} className="size-5" />
        </div>
      </div>
    </div>
  )
}
