import type { ComponentProps } from 'react'
import { cn } from '../../lib/cn'

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex min-h-24 w-full rounded-[var(--radius-input)] bg-background px-3 py-2 text-sm leading-relaxed text-foreground [field-sizing:content]',
        'max-sm:text-base',
        'ring-1 ring-inset ring-input shadow-2xs transition-[box-shadow,border-color,background-color] duration-150',
        'placeholder:text-muted-foreground/80',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        'disabled:cursor-not-allowed disabled:opacity-50',
        'aria-invalid:ring-destructive',
        className,
      )}
      {...props}
    />
  )
}
