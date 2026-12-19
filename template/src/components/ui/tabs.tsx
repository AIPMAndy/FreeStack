import { Tabs as BaseTabs } from '@base-ui/react/tabs'
import type { ComponentProps } from 'react'
import { cn } from '../../lib/cn'

export function Tabs({ className, ...props }: ComponentProps<typeof BaseTabs.Root>) {
  return <BaseTabs.Root data-slot="tabs" className={cn('flex flex-col gap-3', className)} {...props} />
}

export function TabsList({ className, ...props }: ComponentProps<typeof BaseTabs.List>) {
  return (
    <BaseTabs.List
      data-slot="tabs-list"
      className={cn(
        'inline-flex h-auto min-h-9 w-fit items-center gap-0.5 rounded-[var(--radius-input)] bg-muted/90 p-1 text-muted-foreground ring-1 ring-inset ring-foreground/8',
        className,
      )}
      {...props}
    />
  )
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof BaseTabs.Tab>) {
  return (
    <BaseTabs.Tab
      data-slot="tabs-trigger"
      className={cn(
        'inline-flex h-7 max-sm:min-h-9 items-center justify-center gap-1.5 rounded-[max(0px,calc(var(--radius-input)-2px))] px-3 text-xs font-medium whitespace-nowrap transition-[background-color,color,box-shadow] duration-150',
        'outline-none focus-visible:ring-2 focus-visible:ring-ring',
        'hover:text-foreground disabled:pointer-events-none disabled:opacity-45',
        'data-[active]:bg-card data-[active]:text-foreground data-[active]:shadow-2xs data-[active]:ring-1 data-[active]:ring-foreground/8',
        className,
      )}
      {...props}
    />
  )
}

export function TabsContent({ className, ...props }: ComponentProps<typeof BaseTabs.Panel>) {
  return (
    <BaseTabs.Panel
      data-slot="tabs-content"
      className={cn('outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-[var(--radius-card)]', className)}
      {...props}
    />
  )
}
