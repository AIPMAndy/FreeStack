import { AlertTriangle, ChevronLeft, ChevronRight, Loader2, Lock, RefreshCw, Search } from 'lucide-react'
import { useEffect, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { AdminApiError } from '../../admin/ui/api'
import { cn } from '../../lib/cn'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Skeleton } from '../ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table'
import { EmptyState } from './EmptyState'
import { useAdminLocale } from '../../admin/ui/i18n'

export interface DataTableColumn<T> {
  readonly id: string
  readonly header: ReactNode
  readonly cell: (row: T) => ReactNode
  readonly className?: string
  readonly headerClassName?: string
}

export interface DataTableProps<T> {
  readonly columns: readonly DataTableColumn<T>[]
  readonly rows: readonly T[]
  readonly getRowId: (row: T) => string
  readonly total: number
  readonly page: number
  readonly pageSize: number
  readonly onPageChange: (nextPage: number) => void
  readonly searchValue?: string
  readonly onSearchChange?: (nextSearch: string) => void
  readonly searchPlaceholder?: string
  readonly toolbarExtra?: ReactNode
  readonly isLoading?: boolean
  readonly isFetching?: boolean
  readonly error?: Error | null
  readonly onRetry?: () => void
  readonly emptyTitle?: string
  readonly emptyDescription?: string
  readonly onRowClick?: (row: T) => void
  /** Set false when embedded inside an existing Card to avoid double nested card frames. */
  readonly framed?: boolean
  readonly className?: string
}

const INTERACTIVE_SELECTOR = 'a,button,input,select,textarea,label,[role="switch"],[role="button"],[data-interactive]'

/**
 * Controlled server-paginated table with 300ms debounced search, zero-flicker background refetch
 * indicator, responsive horizontal scroll, and deep-linkable pagination state.
 */
export function DataTable<T>({
  columns,
  rows,
  getRowId,
  total,
  page,
  pageSize,
  onPageChange,
  searchValue,
  onSearchChange,
  searchPlaceholder: searchPlaceholderProp,
  toolbarExtra,
  isLoading = false,
  isFetching = false,
  error = null,
  onRetry,
  emptyTitle: emptyTitleProp,
  emptyDescription: emptyDescriptionProp,
  onRowClick,
  framed = true,
  className,
}: DataTableProps<T>) {
  const { locale, t } = useAdminLocale()
  const searchPlaceholder = searchPlaceholderProp ?? t('common.search')
  const emptyTitle = emptyTitleProp ?? t('common.noRecords')
  const emptyDescription = emptyDescriptionProp ?? t('common.noRecordsDesc')

  const [localSearch, setLocalSearch] = useState(searchValue ?? '')

  useEffect(() => {
    setLocalSearch(searchValue ?? '')
  }, [searchValue])

  useEffect(() => {
    if (!onSearchChange) return
    if (localSearch === (searchValue ?? '')) return
    const timer = window.setTimeout(() => {
      onSearchChange(localSearch)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [localSearch, onSearchChange, searchValue])

  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)))
  const effectivePage = Math.min(Math.max(1, page), totalPages)

  useEffect(() => {
    if (effectivePage !== page) onPageChange(effectivePage)
  }, [effectivePage, page, onPageChange])

  const startIdx = total === 0 ? 0 : (effectivePage - 1) * pageSize + 1
  const endIdx = total === 0 ? 0 : Math.min(total, effectivePage * pageSize)

  function isFromInnerControl(target: EventTarget | null): boolean {
    return target instanceof Element && Boolean(target.closest(INTERACTIVE_SELECTOR))
  }

  function handleRowClick(row: T) {
    return (event: MouseEvent<HTMLTableRowElement>) => {
      if (isFromInnerControl(event.target)) return
      onRowClick?.(row)
    }
  }

  function handleRowKeyDown(row: T) {
    return (event: KeyboardEvent<HTMLTableRowElement>) => {
      if (event.target !== event.currentTarget) return
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        onRowClick?.(row)
      }
    }
  }

  return (
    <div data-slot="data-table" className={cn('space-y-3', className)}>
      {(onSearchChange || toolbarExtra) ? (
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          {onSearchChange ? (
            <div className="relative w-full sm:max-w-xs">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                value={localSearch}
                onChange={e => setLocalSearch(e.target.value)}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                className="pl-9"
              />
            </div>
          ) : (
            <div />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {isFetching && !isLoading ? (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                {t('common.updating')}
              </span>
            ) : null}
            {toolbarExtra}
          </div>
        </div>
      ) : null}

      <div
        className={
          framed
            ? 'overflow-hidden rounded-[var(--radius-card)] border-[length:var(--card-border-width)] border-[var(--card-border-color)] bg-card [box-shadow:var(--card-shadow)]'
            : 'min-w-0'
        }
      >
        <Table className={framed ? undefined : 'rounded-none'}>
          <TableHeader>
            <TableRow>
              {columns.map(col => (
                <TableHead key={col.id} className={col.headerClassName}>
                  {col.header}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              Array.from({ length: Math.min(pageSize, 6) }, (_, idx) => `sk-${idx}`).map(skKey => (
                <TableRow key={skKey}>
                  {columns.map(col => (
                    <TableCell key={`${skKey}-${col.id}`}>
                      <Skeleton className="h-4 w-full max-w-[160px]" />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : error ? (
              <TableRow>
                <TableCell colSpan={columns.length} className="p-6">
                  {error instanceof AdminApiError && error.status === 403 ? (
                    <EmptyState
                      icon={Lock}
                      title={locale === 'zh' ? '当前账号无权查看此列表' : 'Permission required'}
                      description={
                        locale === 'zh'
                          ? '你的角色尚未授予此模块的只读权限，请联系站点所有者分配对应角色。'
                          : 'Your administrator role does not include read access to this resource.'
                      }
                      className="border-0 bg-transparent py-6"
                    />
                  ) : (
                    <EmptyState
                      icon={AlertTriangle}
                      title={locale === 'zh' ? '数据加载失败' : 'Failed to load data'}
                      description={error.message || (locale === 'zh' ? '请检查网络连接后重试。' : 'Check your connection and try again.')}
                      action={
                        onRetry ? (
                          <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={onRetry}>
                            <RefreshCw className="size-3.5" aria-hidden="true" />
                            {locale === 'zh' ? '重试' : 'Retry'}
                          </Button>
                        ) : undefined
                      }
                      className="border-0 bg-transparent py-6"
                    />
                  )}
                </TableCell>
              </TableRow>
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={columns.length} className="p-6">
                  <EmptyState
                    title={emptyTitle}
                    description={emptyDescription}
                    className="border-0 bg-transparent py-6"
                  />
                </TableCell>
              </TableRow>
            ) : (
              rows.map(row => (
                <TableRow
                  key={getRowId(row)}
                  tabIndex={onRowClick ? 0 : undefined}
                  onKeyDown={onRowClick ? handleRowKeyDown(row) : undefined}
                  className={
                    onRowClick
                      ? 'cursor-pointer hover:bg-muted/45 focus-visible:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
                      : undefined
                  }
                  onClick={onRowClick ? handleRowClick(row) : undefined}
                >
                  {columns.map(col => (
                    <TableCell key={col.id} className={col.className}>
                      {col.cell(row)}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 bg-muted/25 px-4 py-2.5 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {locale === 'zh'
              ? `共 ${total} 条，当前显示 ${startIdx}–${endIdx} 条`
              : `Showing ${startIdx}–${endIdx} of ${total}`}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1 px-2.5"
              disabled={effectivePage <= 1}
              onClick={() => onPageChange(effectivePage - 1)}
            >
              <ChevronLeft className="size-3.5" aria-hidden="true" />
              {t('common.prev')}
            </Button>
            <span className="px-2 tabular-nums">
              {effectivePage} / {totalPages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1 px-2.5"
              disabled={effectivePage >= totalPages}
              onClick={() => onPageChange(effectivePage + 1)}
            >
              {t('common.next')}
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
