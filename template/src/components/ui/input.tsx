import type { ComponentProps } from 'react'
import { cn } from '../../lib/cn'

export function Input({ className, type = 'text', ...props }: ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'flex h-9 w-full min-w-0 rounded-[var(--radius-input)] bg-background px-3 py-1.5 text-sm text-foreground',
        'max-sm:min-h-11 max-sm:text-base',
        'ring-1 ring-inset ring-input shadow-2xs transition-[box-shadow,border-color,background-color] duration-150',
        'placeholder:text-muted-foreground',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        'disabled:cursor-not-allowed disabled:opacity-50',
        'aria-invalid:ring-destructive',
        className,
      )}
      {...props}
    />
  )
}
