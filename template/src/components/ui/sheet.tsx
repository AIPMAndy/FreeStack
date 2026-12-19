import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { X } from 'lucide-react'
import { useRef, type ComponentProps } from 'react'
import { cn } from '../../lib/cn'
import { useUiLocale } from '../../lib/ui-locale'

export const Sheet = BaseDialog.Root
export const SheetTrigger = BaseDialog.Trigger
export const SheetClose = BaseDialog.Close
export const SheetPortal = BaseDialog.Portal

export type SheetSide = 'top' | 'right' | 'bottom' | 'left'

const sideClasses: Record<SheetSide, string> = {
  right:
    'inset-y-0 right-0 h-dvh w-[min(24rem,88vw)] border-l border-border/80 data-[starting-style]:translate-x-full data-[ending-style]:translate-x-full',
  left:
    'inset-y-0 left-0 h-dvh w-[min(20rem,86vw)] border-r border-border/80 data-[starting-style]:-translate-x-full data-[ending-style]:-translate-x-full',
  top:
    'inset-x-0 top-0 max-h-[85dvh] border-b border-border/80 data-[starting-style]:-translate-y-full data-[ending-style]:-translate-y-full',
  bottom:
    'inset-x-0 bottom-0 max-h-[85dvh] rounded-t-2xl border-t border-border/80 data-[starting-style]:translate-y-full data-[ending-style]:translate-y-full',
}

export interface SheetContentProps extends ComponentProps<typeof BaseDialog.Popup> {
  side?: SheetSide
  showCloseButton?: boolean
  closeLabel?: string
}

export function SheetContent({
  side = 'right',
  showCloseButton = true,
  closeLabel: closeLabelProp,
  className,
  children,
  ...props
}: SheetContentProps) {
  const locale = useUiLocale()
  const closeLabel = closeLabelProp ?? (locale === 'zh' ? '关闭' : 'Close')
  const popupRef = useRef<HTMLDivElement | null>(null)
  return (
    <SheetPortal>
      <BaseDialog.Backdrop
        data-slot="sheet-backdrop"
        className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs transition-opacity duration-200 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 dark:bg-black/60"
      />
      <BaseDialog.Popup
        ref={popupRef}
        tabIndex={-1}
        initialFocus={popupRef}
        data-slot="sheet-content"
        className={cn(
          'fixed z-50 flex flex-col gap-4 bg-popover/96 p-5 text-popover-foreground shadow-2xl backdrop-blur-xl outline-none',
          'transition-transform duration-200 ease-out',
          sideClasses[side],
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton ? (
          <BaseDialog.Close
            aria-label={closeLabel}
            className="absolute top-4 right-4 z-10 inline-flex size-8 items-center justify-center rounded-[var(--radius-input)] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:size-11"
          >
            <X className="size-4" aria-hidden="true" />
          </BaseDialog.Close>
        ) : null}
      </BaseDialog.Popup>
    </SheetPortal>
  )
}

export function SheetHeader({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="sheet-header" className={cn('flex flex-col gap-1 pr-6', className)} {...props} />
}

export function SheetFooter({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="sheet-footer" className={cn('mt-auto flex flex-col gap-2 pt-3', className)} {...props} />
}

export function SheetTitle({ className, ...props }: ComponentProps<typeof BaseDialog.Title>) {
  return (
    <BaseDialog.Title
      data-slot="sheet-title"
      className={cn('font-display text-base font-[var(--heading-weight)] tracking-[var(--heading-tracking)] text-foreground', className)}
      {...props}
    />
  )
}

export function SheetDescription({ className, ...props }: ComponentProps<typeof BaseDialog.Description>) {
  return (
    <BaseDialog.Description
      data-slot="sheet-description"
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  )
}
