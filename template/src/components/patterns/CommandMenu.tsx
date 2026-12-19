import { Loader2, Search } from 'lucide-react'
import { useEffect, useMemo, useState, type ComponentType } from 'react'
import { useAdminLocale } from '../../admin/ui/i18n'
import { cn } from '../../lib/cn'
import { Dialog, DialogContent, DialogTitle } from '../ui/dialog'
import { Input } from '../ui/input'

export interface CommandItem {
  readonly id: string
  readonly label: string
  readonly subtitle?: string
  readonly group: string
  readonly keywords?: readonly string[]
  readonly icon?: ComponentType<{ className?: string }>
  readonly alwaysShow?: boolean
  readonly onSelect: () => void
}

export interface CommandMenuProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly items: readonly CommandItem[]
  readonly placeholder?: string
  readonly onQueryChange?: (query: string) => void
  readonly isSearching?: boolean
}

export function CommandMenu({
  open,
  onOpenChange,
  items,
  placeholder,
  onQueryChange,
  isSearching = false,
}: CommandMenuProps) {
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'
  const effectivePlaceholder =
    placeholder ?? (zh ? '跳转到页面、配置，或搜索用户 / 订单…' : 'Jump to page, settings, or search user / order…')
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        onOpenChange(!open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onOpenChange, open])

  useEffect(() => {
    onQueryChange?.(open ? query : '')
  }, [open, query, onQueryChange])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return items.filter(i => !i.alwaysShow)
    return items.filter(item => {
      if (item.alwaysShow) return true
      if (item.label.toLowerCase().includes(q) || item.group.toLowerCase().includes(q)) return true
      if (item.subtitle?.toLowerCase().includes(q)) return true
      return item.keywords?.some(k => k.toLowerCase().includes(q)) ?? false
    })
  }, [items, query])

  const boundedIndex = Math.min(activeIndex, Math.max(0, filtered.length - 1))

  function execute(item: CommandItem) {
    onOpenChange(false)
    setQuery('')
    setActiveIndex(0)
    item.onSelect()
  }

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next) {
          setQuery('')
          setActiveIndex(0)
        }
        onOpenChange(next)
      }}
    >
      <DialogContent showCloseButton={false} className="gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogTitle className="sr-only">{zh ? '命令菜单' : 'Command Menu'}</DialogTitle>
        <div className="flex items-center gap-2 border-b border-border/80 px-3.5 py-2.5">
          {isSearching ? (
            <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
          ) : (
            <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <Input
            autoFocus
            value={query}
            onChange={e => {
              setQuery(e.target.value)
              setActiveIndex(0)
            }}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActiveIndex(i => (filtered.length ? (i + 1) % filtered.length : 0))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActiveIndex(i => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0))
              } else if (e.key === 'Enter' && filtered[boundedIndex]) {
                e.preventDefault()
                execute(filtered[boundedIndex])
              }
            }}
            placeholder={effectivePlaceholder}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls="admin-command-listbox"
            aria-activedescendant={filtered[boundedIndex] ? `admin-cmd-opt-${encodeURIComponent(filtered[boundedIndex].id)}` : undefined}
            className="h-8 border-0 bg-transparent px-0 shadow-none ring-0 focus-visible:ring-0"
          />
          <kbd className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">ESC</kbd>
        </div>

        <div id="admin-command-listbox" className="max-h-80 overflow-y-auto p-1.5" role="listbox" aria-label={zh ? '命令列表' : 'Commands'}>
          {filtered.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-muted-foreground">
              {isSearching ? (zh ? '搜索中…' : 'Searching…') : zh ? '未找到匹配的命令或记录' : 'No matching commands or records'}
            </div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon
              const selected = idx === boundedIndex
              return (
                <button
                  key={item.id}
                  id={`admin-cmd-opt-${encodeURIComponent(item.id)}`}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  ref={el => {
                    if (selected && el) el.scrollIntoView({ block: 'nearest' })
                  }}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => execute(item)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                    selected ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-accent/50',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    {Icon ? <Icon className="size-4 shrink-0 text-muted-foreground" /> : null}
                    <span className="min-w-0">
                      <span className="block truncate">{item.label}</span>
                      {item.subtitle ? (
                        <span className="block truncate font-mono text-[11px] text-muted-foreground">
                          {item.subtitle}
                        </span>
                      ) : null}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">{item.group}</span>
                </button>
              )
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
