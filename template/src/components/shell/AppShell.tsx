import { useCallback, useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { cn } from '../../lib/cn'
import { Badge } from '../ui/badge'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  type SidebarGroupSummaryBadge,
  SidebarHeader,
  SidebarInset,
  SidebarItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from '../ui/sidebar'

export interface AppShellNavItem {
  readonly id: string
  readonly label: string
  readonly href: string
  readonly icon?: ComponentType<{ className?: string }>
  readonly badge?: number | string
  readonly badgeVariant?: 'default' | 'secondary' | 'destructive' | 'outline' | 'success' | 'warning' | 'info'
  readonly badgeStyle?: 'pill' | 'quiet'
}

export interface AppShellNavGroup {
  readonly id: string
  readonly label: string
  readonly items: readonly AppShellNavItem[]
  readonly collapsible?: boolean
  readonly defaultOpen?: boolean
}

export interface AppShellProps {
  readonly brand: ReactNode
  readonly groups: readonly AppShellNavGroup[]
  readonly activePath: string
  readonly onNavigate: (href: string) => void
  readonly defaultCollapsed?: boolean
  readonly topbarLeft?: ReactNode
  readonly topbarRight?: ReactNode
  readonly sidebarTop?: ReactNode
  readonly sidebarBottomCard?: ReactNode
  readonly sidebarFooter?: ReactNode
  readonly groupCollapseStorageKey?: string
  readonly mobileTitle?: string
  readonly children: ReactNode
  readonly className?: string
  readonly contentClassName?: string
}

function isNavItemActive(activePath: string, href: string): boolean {
  const cleanActive = activePath.replace(/\/+$/, '') || '/'
  const cleanHref = href.split('?')[0]?.replace(/\/+$/, '') || '/'
  if (cleanHref === '/admin' || cleanHref === '/account') {
    return cleanActive === cleanHref
  }
  return cleanActive === cleanHref || cleanActive.startsWith(`${cleanHref}/`)
}

function computeGroupSummaryBadge(items: readonly AppShellNavItem[]): SidebarGroupSummaryBadge | undefined {
  let count = 0
  let severity = 0
  for (const item of items) {
    if (item.badgeStyle === 'quiet') continue
    if (typeof item.badge !== 'number' || item.badge <= 0) continue
    if (item.badgeVariant !== 'destructive' && item.badgeVariant !== 'warning' && item.badgeVariant !== 'info') continue
    count += item.badge
    const rank = item.badgeVariant === 'destructive' ? 3 : item.badgeVariant === 'warning' ? 2 : 1
    if (rank > severity) severity = rank
  }
  if (count === 0) return undefined
  return {
    count,
    variant: severity === 3 ? 'destructive' : severity === 2 ? 'warning' : 'info',
  }
}

function ShellNavList({
  groups,
  activePath,
  onNavigate,
  storageKey,
}: {
  groups: readonly AppShellNavGroup[]
  activePath: string
  onNavigate: (href: string) => void
  storageKey?: string
}) {
  const { collapsed, setMobileOpen } = useSidebar()
  const [openMap, setOpenMap] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {}
    for (const group of groups) {
      if (group.collapsible) initial[group.id] = group.defaultOpen !== false
    }
    return initial
  })

  useEffect(() => {
    if (!storageKey || typeof window === 'undefined') return
    try {
      const raw = window.localStorage.getItem(storageKey)
      if (!raw) return
      const parsed = JSON.parse(raw) as Record<string, unknown>
      setOpenMap(prev => {
        const next = { ...prev }
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'boolean') next[k] = v
        }
        return next
      })
    } catch {
      // Ignore unavailable storage or malformed persisted state.
    }
  }, [storageKey])

  const handleGroupToggle = useCallback(
    (groupId: string, nextOpen: boolean) => {
      setOpenMap(prev => {
        const updated = { ...prev, [groupId]: nextOpen }
        if (storageKey && typeof window !== 'undefined') {
          try {
            window.localStorage.setItem(storageKey, JSON.stringify(updated))
          } catch {
            // Ignore quota or privacy-mode storage errors.
          }
        }
        return updated
      })
    },
    [storageKey],
  )

  return (
    <>
      {groups.map(group => {
        if (group.items.length === 0) return null
        const hasActive = group.items.some(item => isNavItemActive(activePath, item.href))
        const isGroupOpen = openMap[group.id] ?? group.defaultOpen !== false
        const summaryBadge = group.collapsible ? computeGroupSummaryBadge(group.items) : undefined
        return (
          <SidebarGroup
            key={group.id}
            label={group.label}
            collapsible={group.collapsible}
            open={isGroupOpen}
            defaultOpen={group.defaultOpen !== false}
            forceOpen={hasActive}
            onOpenChange={next => handleGroupToggle(group.id, next)}
            summaryBadge={summaryBadge}
          >
            {group.items.map(item => {
              const active = isNavItemActive(activePath, item.href)
              const Icon = item.icon
              const hasBadge =
                item.badge !== undefined && item.badge !== null && item.badge !== 0 && item.badge !== ''
              const isQuiet = item.badgeStyle === 'quiet'
              return (
                <SidebarItem
                  key={item.id}
                  active={active}
                  title={collapsed ? item.label : undefined}
                  onClick={() => {
                    setMobileOpen(false)
                    onNavigate(item.href)
                  }}
                >
                  {Icon ? (
                    <span className="relative inline-flex shrink-0 items-center justify-center">
                      <Icon className="size-4 shrink-0" />
                      {collapsed && hasBadge && !isQuiet ? (
                        <span
                          aria-hidden="true"
                          className={cn(
                            'absolute -right-1 -top-1 size-2 rounded-full ring-2 ring-sidebar',
                            item.badgeVariant === 'warning' ? 'bg-warning' : item.badgeVariant === 'destructive' ? 'bg-destructive' : 'bg-primary',
                          )}
                        />
                      ) : null}
                    </span>
                  ) : null}
                  {!collapsed ? (
                    <>
                      <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
                      {hasBadge ? (
                        isQuiet ? (
                          <span className="shrink-0 text-[11px] font-medium text-muted-foreground tabular-nums">
                            {item.badge}
                          </span>
                        ) : (
                          <Badge
                            variant={item.badgeVariant ?? 'secondary'}
                            className="h-5 min-w-5 justify-center px-1.5 text-[11px] tabular-nums"
                          >
                            {item.badge}
                          </Badge>
                        )
                      ) : null}
                    </>
                  ) : null}
                </SidebarItem>
              )
            })}
          </SidebarGroup>
        )
      })}
    </>
  )
}

/**
 * Shared application chrome for Admin Console and User Account Workspace.
 * Zero domain coupling: accepts declarative nav groups, topbar slots, search/meter slots, and footer.
 */
export function AppShell({
  brand,
  groups,
  activePath,
  onNavigate,
  defaultCollapsed = false,
  topbarLeft,
  topbarRight,
  sidebarTop,
  sidebarBottomCard,
  sidebarFooter,
  groupCollapseStorageKey,
  mobileTitle = 'Navigation',
  children,
  className,
  contentClassName,
}: AppShellProps) {
  return (
    <SidebarProvider defaultCollapsed={defaultCollapsed} className={className}>
      <Sidebar mobileTitle={mobileTitle}>
        <SidebarHeader>{brand}</SidebarHeader>
        {sidebarTop ? (
          <div data-slot="sidebar-top" className="shrink-0 px-2.5 pt-2.5">
            {sidebarTop}
          </div>
        ) : null}
        <SidebarContent>
          <ShellNavList
            groups={groups}
            activePath={activePath}
            onNavigate={onNavigate}
            storageKey={groupCollapseStorageKey}
          />
        </SidebarContent>
        {sidebarBottomCard ? (
          <div data-slot="sidebar-bottom-card" className="shrink-0 px-2.5 pb-2">
            {sidebarBottomCard}
          </div>
        ) : null}
        {sidebarFooter ? <SidebarFooter>{sidebarFooter}</SidebarFooter> : null}
      </Sidebar>

      <SidebarInset>
        <header
          data-slot="app-shell-header"
          className="sticky top-[var(--top-banner-h,0px)] z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border/80 bg-background/85 px-4 backdrop-blur-xl sm:px-6"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <SidebarTrigger />
            {topbarLeft}
          </div>
          {topbarRight ? <div className="flex shrink-0 items-center gap-2">{topbarRight}</div> : null}
        </header>

        <main
          data-slot="app-shell-main"
          className={cn(
            'mx-auto flex w-full max-w-[1400px] min-w-0 flex-1 flex-col gap-6 px-4 py-6 sm:px-6 lg:px-8',
            contentClassName,
          )}
        >
          {children}
        </main>
      </SidebarInset>
    </SidebarProvider>
  )
}
