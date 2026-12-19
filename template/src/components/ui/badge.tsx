import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '../../lib/cn'

export const badgeVariants = cva(
  [
    'inline-flex w-fit shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[var(--radius-badge)] px-2.5 py-0.5',
    'text-xs font-medium tracking-tight tabular-nums transition-colors',
    '[&_svg]:pointer-events-none [&_svg]:size-3',
  ].join(' '),
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground',
        secondary: 'bg-secondary text-secondary-foreground ring-1 ring-inset ring-foreground/8',
        outline: 'bg-transparent text-foreground ring-1 ring-inset ring-foreground/15',
        destructive: 'bg-destructive/12 text-destructive-ink ring-1 ring-inset ring-destructive/25',
        success: 'bg-success/12 text-success-ink ring-1 ring-inset ring-success/25',
        warning: 'bg-warning/16 text-warning-ink ring-1 ring-inset ring-warning/35',
        info: 'bg-info/12 text-info-ink ring-1 ring-inset ring-info/25',
      },
    },
    defaultVariants: {
      variant: 'secondary',
    },
  },
)

export interface BadgeProps extends ComponentProps<'span'>, VariantProps<typeof badgeVariants> {
  render?: useRender.ComponentProps<'span'>['render']
}

export function Badge({ className, variant, render, ...props }: BadgeProps) {
  return useRender({
    defaultTagName: 'span',
    render,
    props: mergeProps<'span'>(
      {
        'data-slot': 'badge',
        className: cn(badgeVariants({ variant }), className),
      } as ComponentProps<'span'>,
      props,
    ),
  })
}
