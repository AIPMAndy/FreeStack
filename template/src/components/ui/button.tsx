import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import { cn } from '../../lib/cn'

export const buttonVariants = cva(
  [
    'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[var(--radius-button)] text-sm font-medium',
    'transition-[background-color,color,border-color,box-shadow,transform,opacity] duration-150',
    'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
    'disabled:pointer-events-none disabled:opacity-45',
    'active:not-aria-[haspopup]:translate-y-px',
    '[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
  ].join(' '),
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground [box-shadow:var(--button-primary-shadow)] hover:bg-[var(--primary-hover)]',
        secondary: 'bg-secondary text-secondary-foreground ring-1 ring-inset ring-foreground/10 hover:bg-accent',
        outline: 'bg-card text-foreground ring-1 ring-inset ring-foreground/12 shadow-2xs hover:bg-accent hover:text-accent-foreground',
        ghost: 'text-muted-foreground hover:bg-accent hover:text-foreground',
        destructive: 'bg-destructive text-destructive-foreground shadow-xs hover:bg-destructive/90',
        link: 'text-primary-ink underline-offset-4 hover:underline active:translate-y-0',
      },
      size: {
        default: 'h-9 px-3.5 py-2 max-sm:min-h-11',
        sm: 'h-8 px-2.5 text-xs max-sm:min-h-11',
        lg: 'h-11 px-5 text-sm',
        icon: 'size-9 max-sm:size-11',
        'icon-sm': 'size-8 max-sm:size-11',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

export interface ButtonProps extends ComponentProps<'button'>, VariantProps<typeof buttonVariants> {
  render?: useRender.ComponentProps<'button'>['render']
}

export function Button({ className, variant, size, render, type = 'button', ...props }: ButtonProps) {
  return useRender({
    defaultTagName: 'button',
    render,
    props: mergeProps<'button'>(
      {
        type: render ? undefined : type,
        className: cn(buttonVariants({ variant, size }), className),
      },
      props,
    ),
  })
}
