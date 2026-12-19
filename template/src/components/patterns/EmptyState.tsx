import type { ComponentType, ReactNode } from 'react'
import { cn } from '../../lib/cn'

export interface EmptyStateProps {
  readonly icon?: ComponentType<{ className?: string }>
  readonly title: string
  readonly description?: string
  readonly action?: ReactNode
  readonly className?: string
}

export function EmptyState({ icon: Icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      data-slot="empty-state"
      className={cn(
        'flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border/90 bg-card/50 px-6 py-12 text-center',
        className,
      )}
    >
      {Icon ? (
        <div className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground ring-1 ring-foreground/8">
          <Icon className="size-5" aria-hidden="true" />
        </div>
      ) : null}
      <div className="max-w-md space-y-1">
        <h3 className="font-display text-sm font-semibold tracking-tight text-foreground">{title}</h3>
        {description ? <p className="text-xs leading-relaxed text-muted-foreground">{description}</p> : null}
      </div>
      {action ? <div className="pt-1">{action}</div> : null}
    </div>
  )
}
