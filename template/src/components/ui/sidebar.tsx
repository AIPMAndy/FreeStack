import { ChevronDown, PanelLeft, Search } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { cn } from '../../lib/cn'
import { useUiLocale } from '../../lib/ui-locale'
import { Badge } from './badge'
import { Button } from './button'
import { Sheet, SheetContent, SheetTitle } from './sheet'

interface SidebarContextValue {
  collapsed: boolean
  setCollapsed: (next: boolean) => void
  toggleCollapsed: () => void
  mobileOpen: boolean
  setMobileOpen: (next: boolean) => void
}

const SidebarContext = createContext<SidebarContextValue | null>(null)

export function useSidebar(): SidebarContextValue {
  const ctx = useContext(SidebarContext)
  if (!ctx) throw new Error('useSidebar must be used within <SidebarProvider>.')
  return ctx
}

export function SidebarProvider({
  defaultCollapsed = false,
  shortcutKey = 'b',
  className,
  children,
}: {
  defaultCollapsed?: boolean
  shortcutKey?: string
  className?: string
  children: ReactNode
}) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed)
  const [mobileOpen, setMobileOpen] = useState(false)

  // Re-sync only when the explicit default prop value itself changes (e.g. saved ADMIN_SIDEBAR_DEFAULT).
  useEffect(() => {
    setCollapsed(defaultCollapsed)
  }, [defaultCollapsed])

  const handleSetCollapsed = useCallback((next: boolean) => {
    setCollapsed(next)
  }, [])

  const toggleCollapsed = useCallback(() => {
    setCollapsed(prev => !prev)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === shortcutKey) {
        event.preventDefault()
        toggleCollapsed()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [shortcutKey, toggleCollapsed])

  const value = useMemo(
    () => ({ collapsed, setCollapsed: handleSetCollapsed, toggleCollapsed, mobileOpen, setMobileOpen }),
    [collapsed, handleSetCollapsed, mobileOpen, toggleCollapsed],
  )

  return (
    <SidebarContext.Provider value={value}>
      <div
        data-slot="sidebar-wrapper"
        data-collapsed={collapsed ? 'true' : 'false'}
        className={cn('flex min-h-dvh w-full bg-background text-foreground', className)}
      >
        {children}
      </div>
    </SidebarContext.Provider>
  )
}

export function Sidebar({
  className,
  mobileTitle = 'Navigation',
  children,
  ...props
}: ComponentProps<'aside'> & { mobileTitle?: string }) {
  const ctx = useSidebar()
  const { collapsed, mobileOpen, setMobileOpen } = ctx
  const mobileCtx = useMemo(() => ({ ...ctx, collapsed: false }), [ctx])
  return (
    <>
      <aside
        data-slot="sidebar"
        data-collapsed={collapsed ? 'true' : 'false'}
        className={cn(
          'sticky top-[var(--top-banner-h,0px)] hidden h-[calc(100dvh-var(--top-banner-h,0px))] shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground',
          'transition-[width] duration-200 ease-out md:flex',
          collapsed ? 'w-16' : 'w-60',
          className,
        )}
        {...props}
      >
        {children}
      </aside>
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" className="bg-sidebar p-3 text-sidebar-foreground md:hidden">
          <SheetTitle className="sr-only">{mobileTitle}</SheetTitle>
          <SidebarContext.Provider value={mobileCtx}>
            <div className="flex h-full flex-col">{children}</div>
          </SidebarContext.Provider>
        </SheetContent>
      </Sheet>
    </>
  )
}

export function SidebarHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-header"
      className={cn('flex h-14 shrink-0 items-center gap-2 border-b border-sidebar-border/80 px-3', className)}
      {...props}
    />
  )
}

export function SidebarContent({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-content"
      className={cn('flex flex-1 flex-col gap-2 overflow-y-auto px-2.5 py-2', className)}
      {...props}
    />
  )
}

export function SidebarFooter({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-footer"
      className={cn('mt-auto flex flex-col gap-1 border-t border-sidebar-border/80 p-2.5', className)}
      {...props}
    />
  )
}

export interface SidebarGroupSummaryBadge {
  readonly count: number
  readonly variant?: 'destructive' | 'warning' | 'info' | 'secondary'
}

export function SidebarGroup({
  className,
  collapsible = false,
  open: controlledOpen,
  defaultOpen = true,
  forceOpen = false,
  onOpenChange,
  label,
  summaryBadge,
  children,
  ...props
}: ComponentProps<'div'> & {
  collapsible?: boolean
  open?: boolean
  defaultOpen?: boolean
  forceOpen?: boolean
  onOpenChange?: (open: boolean) => void
  label?: ReactNode
  summaryBadge?: SidebarGroupSummaryBadge
}) {
  const { collapsed } = useSidebar()
  const generatedId = useId()
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const rawOpen = controlledOpen ?? uncontrolledOpen
  const isOpen = collapsed || !collapsible || forceOpen || rawOpen

  const handleToggle = () => {
    if (!collapsible || forceOpen) return
    const next = !rawOpen
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  return (
    <div data-slot="sidebar-group" data-open={isOpen ? 'true' : 'false'} className={cn('flex flex-col gap-0.5', className)} {...props}>
      {label !== undefined && !collapsed ? (
        collapsible ? (
          <button
            type="button"
            aria-expanded={isOpen}
            aria-controls={generatedId}
            onClick={handleToggle}
            disabled={forceOpen}
            className={cn(
              'group flex h-6 w-full items-center justify-between gap-1.5 rounded-[var(--radius-button)] px-2.5 text-left text-[11px] font-semibold tracking-wider text-muted-foreground uppercase transition-colors max-md:min-h-11',
              'outline-none focus-visible:ring-2 focus-visible:ring-ring',
              forceOpen ? 'cursor-default' : 'hover:bg-sidebar-accent/45 hover:text-sidebar-foreground',
            )}
          >
            <span className="truncate">{label}</span>
            <span className="flex shrink-0 items-center gap-1.5">
              {!isOpen && summaryBadge && summaryBadge.count > 0 ? (
                <Badge
                  variant={summaryBadge.variant ?? 'warning'}
                  className="h-4 min-w-4 justify-center px-1 text-[11px] leading-none tabular-nums"
                >
                  {summaryBadge.count}
                </Badge>
              ) : null}
              <ChevronDown
                aria-hidden="true"
                className={cn(
                  'size-3 text-muted-foreground/70 transition-transform duration-150',
                  !isOpen && '-rotate-90',
                  !forceOpen && 'group-hover:text-sidebar-foreground',
                )}
              />
            </span>
          </button>
        ) : (
          <SidebarGroupLabel>{label}</SidebarGroupLabel>
        )
      ) : null}
      {isOpen ? (
        <div id={generatedId} className="flex flex-col gap-0.5">
          {children}
        </div>
      ) : null}
    </div>
  )
}

export function SidebarGroupLabel({ className, ...props }: ComponentProps<'div'>) {
  const { collapsed } = useSidebar()
  if (collapsed) return null
  return (
    <div
      data-slot="sidebar-group-label"
      className={cn('px-2.5 pb-0.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase', className)}
      {...props}
    />
  )
}

export function SidebarSearchTrigger({
  label,
  shortcut = '⌘K',
  className,
  onClick,
}: {
  label: string
  shortcut?: string
  className?: string
  onClick: () => void
}) {
  const { collapsed } = useSidebar()
  if (collapsed) {
    return (
      <button
        type="button"
        aria-label={label}
        title={`${label} (${shortcut})`}
        onClick={onClick}
        className={cn(
          'flex h-8 w-full items-center justify-center rounded-[var(--radius-input)] border border-sidebar-border bg-background/60 text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground max-md:min-h-11',
          'outline-none focus-visible:ring-2 focus-visible:ring-ring',
          className,
        )}
      >
        <Search className="size-3.5" aria-hidden="true" />
      </button>
    )
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex h-8 w-full items-center gap-2 rounded-[var(--radius-input)] border border-sidebar-border bg-background/60 px-2.5 text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-foreground max-md:min-h-11',
        'outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
    >
      <Search className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      <kbd className="shrink-0 rounded-[var(--radius-button)] bg-muted px-1.5 py-0.5 font-mono text-[11px] leading-none text-muted-foreground">
        {shortcut}
      </kbd>
    </button>
  )
}

export function SidebarTreeBranch({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return (
    <div
      data-slot="sidebar-tree-branch"
      className={cn('ml-3.5 flex flex-col gap-0.5 border-l border-border/80 pl-2.5', className)}
    >
      {children}
    </div>
  )
}

export function SidebarMeter({
  label,
  value,
  progress,
  warning = false,
  action,
  className,
}: {
  label: string
  value: string
  progress?: number
  warning?: boolean
  action?: ReactNode
  className?: string
}) {
  const { collapsed } = useSidebar()
  if (collapsed) return null
  const clamped = typeof progress === 'number' ? Math.max(0, Math.min(100, progress)) : null
  return (
    <div
      data-slot="sidebar-meter"
      className={cn(
        'flex max-h-14 flex-col justify-center gap-1.5 rounded-[var(--radius-card)] bg-muted/45 px-2.5 py-2 ring-1 ring-foreground/6',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate text-[11px] font-medium text-muted-foreground">{label}</span>
          <span className={cn('shrink-0 text-xs font-semibold tabular-nums', warning ? 'text-warning-ink' : 'text-foreground')}>
            {value}
          </span>
        </div>
        {action}
      </div>
      {clamped !== null ? (
        <div className="h-1 w-full overflow-hidden rounded-[var(--radius-button)] bg-foreground/10" aria-hidden="true">
          <div
            className={cn('h-full transition-[width] duration-200', warning ? 'bg-warning' : 'bg-primary')}
            style={{ width: `${clamped}%` }}
          />
        </div>
      ) : null}
    </div>
  )
}

export function SidebarItem({
  active = false,
  className,
  ...props
}: ComponentProps<'button'> & { active?: boolean }) {
  const { collapsed } = useSidebar()
  return (
    <button
      type="button"
      data-slot="sidebar-item"
      data-active={active ? 'true' : 'false'}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex h-8 w-full items-center gap-2.5 rounded-[var(--radius-button)] px-2.5 text-[13px] font-medium transition-colors max-md:min-h-11 max-md:text-sm',
        'outline-none focus-visible:ring-2 focus-visible:ring-ring',
        '[&_svg]:size-4 [&_svg]:shrink-0',
        active
          ? 'bg-sidebar-accent text-sidebar-accent-foreground ring-1 ring-inset ring-foreground/8 shadow-2xs'
          : 'text-muted-foreground hover:bg-sidebar-accent/65 hover:text-sidebar-foreground',
        collapsed && 'justify-center px-0',
        className,
      )}
      {...props}
    />
  )
}

export function SidebarTrigger({
  className,
  label: labelProp,
  onClick,
  ...props
}: ComponentProps<typeof Button> & { label?: string }) {
  const locale = useUiLocale()
  const label = labelProp ?? (locale === 'zh' ? '切换侧边栏' : 'Toggle sidebar')
  const { toggleCollapsed, setMobileOpen, collapsed } = useSidebar()
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      aria-expanded={!collapsed}
      className={cn('text-muted-foreground hover:text-foreground', className)}
      {...props}
      onClick={event => {
        onClick?.(event)
        if (event.defaultPrevented) return
        if (typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches) {
          setMobileOpen(true)
        } else {
          toggleCollapsed()
        }
      }}
    >
      <PanelLeft className="size-4" aria-hidden="true" />
    </Button>
  )
}

export function SidebarInset({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="sidebar-inset" className={cn('flex min-w-0 flex-1 flex-col', className)} {...props} />
}
