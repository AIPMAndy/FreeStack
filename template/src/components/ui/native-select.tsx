import { ChevronDown } from 'lucide-react'
import type { ComponentProps } from 'react'
import { cn } from '../../lib/cn'

export interface NativeSelectProps extends Omit<ComponentProps<'select'>, 'size'> {
  size?: 'sm' | 'default'
  wrapperClassName?: string
}

/**
 * Refined native <select> wrapper following Apple HIG surface & focus-ring standards.
 * Eliminates harsh default OS dropdown arrows while preserving native mobile wheel pickers
 * and keyboard accessibility across Admin & Account panels.
 */
export function NativeSelect({
  className,
  wrapperClassName,
  size = 'default',
  disabled,
  children,
  ...props
}: NativeSelectProps) {
  return (
    <span
      data-slot="native-select-wrapper"
      className={cn('relative inline-flex w-full min-w-0 items-center', wrapperClassName)}
    >
      <select
        data-slot="native-select"
        disabled={disabled}
        className={cn(
          'w-full min-w-0 appearance-none rounded-[var(--radius-input)] bg-background pr-8 text-foreground',
          'ring-1 ring-inset ring-input shadow-2xs transition-[box-shadow,border-color,background-color] duration-150',
          'hover:ring-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          'disabled:cursor-not-allowed disabled:opacity-50',
          size === 'sm'
            ? 'h-8 pl-2.5 text-xs max-sm:min-h-11 max-sm:text-base'
            : 'h-9 pl-3 text-sm max-sm:min-h-11 max-sm:text-base',
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute right-2.5 text-muted-foreground',
          size === 'sm' ? 'size-3.5' : 'size-4',
          disabled && 'opacity-50',
        )}
      />
    </span>
  )
}
