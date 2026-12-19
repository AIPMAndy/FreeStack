import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { createFileRoute, useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { adminFetch, formatEpoch, formatMoney, hasAdminCapability } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { useAdminLocale } from '../../admin/ui/i18n'
import { translateRoleCode } from '../../admin/ui/labels'
import { DataTable, type DataTableColumn } from '../../components/patterns/DataTable'
import { UserCell } from '../../components/patterns/UserCell'
import { Badge } from '../../components/ui/badge'
import { NativeSelect } from '../../components/ui/native-select'

export const Route = createFileRoute('/admin/users')({
  component: AdminUsersPage,
})

interface UserListItem {
  userId: string
  accountId: string | null
  displayName: string | null
  emailVerified: boolean
  authKind: string
  status: 'active' | 'banned' | 'deleted'
  balance: number
  paidOrders: number
  paidMinor: number
  paidCurrency?: string
  roles: string[]
  attribution: { utmSource: string | null; country: string | null; locale: string | null }
  createdAt: number | null
}

interface UsersListResponse {
  items: UserListItem[]
  total: number
  page: number
  pageSize: number
}

function AdminUsersPage() {
  const navigate = useNavigate()
  const { locale, t } = useAdminLocale()
  const zh = locale === 'zh'
  const searchStr = useRouterState({ select: state => state.location.searchStr })
  const urlParams = new URLSearchParams(searchStr)
  const urlSearch = urlParams.get('search') ?? ''
  const urlStatus = (urlParams.get('status') ?? 'all') as 'all' | 'active' | 'banned' | 'deleted'
  const urlSource = urlParams.get('utm_source') ?? '__ALL__'
  const urlRole = urlParams.get('role') ?? '__ALL__'
  const rawPageSize = Number(urlParams.get('pageSize') ?? '20')
  const urlPageSize = rawPageSize === 50 || rawPageSize === 100 ? rawPageSize : 20

  const { session } = useAdminSession()
  const actorId = session.principal.actorId
  const canReadRoles = hasAdminCapability(session, 'admin.rbac.read')

  const [page, setPage] = useState(1)
  const [search, setSearch] = useState(urlSearch)
  const [status, setStatus] = useState<'all' | 'active' | 'banned' | 'deleted'>(urlStatus)
  const [utmSource, setUtmSource] = useState(urlSource)
  const [role, setRole] = useState(urlRole)
  const [pageSize, setPageSize] = useState(urlPageSize)

  useEffect(() => {
    setSearch(urlSearch)
    setStatus(urlStatus)
    setUtmSource(urlSource)
    setRole(urlRole)
    setPageSize(urlPageSize)
  }, [urlSearch, urlStatus, urlSource, urlRole, urlPageSize])

  const sourcesQuery = useQuery({
    queryKey: ['admin-user-sources', actorId],
    queryFn: () =>
      adminFetch<{ utmSources: Array<{ value: string; count: number }> }>('/api/admin/users/sources'),
  })

  const rolesQuery = useQuery({
    queryKey: ['admin-rbac-roles', actorId],
    enabled: canReadRoles,
    queryFn: () =>
      adminFetch<{ roles: Array<{ id: string; code: string; name: string; status: string }> }>('/api/admin/rbac/roles'),
  })

  const usersQuery = useQuery({
    queryKey: ['admin-users', page, search, status, utmSource, role, pageSize, actorId],
    placeholderData: keepPreviousData,
    queryFn: () =>
      adminFetch<UsersListResponse>('/api/admin/users', {
        query: {
          page,
          pageSize,
          search: search || undefined,
          status,
          ...(role !== '__ALL__' ? { role } : {}),
          ...(utmSource !== '__ALL__' ? { utmSource } : {}),
        },
      }),
  })

  const columns: readonly DataTableColumn<UserListItem>[] = [
    {
      id: 'user',
      header: locale === 'zh' ? '用户' : 'User',
      cell: row => (
        <UserCell
          userId={row.userId}
          displayName={row.displayName}
          status={row.status}
          onOpen={id => void navigate({ to: '/admin/users/$id', params: { id } })}
        />
      ),
    },
    {
      id: 'roles',
      header: locale === 'zh' ? '角色' : 'Roles',
      cell: row =>
        row.roles.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {row.roles.map(role => (
              <Badge key={role} variant={role === 'super_admin' ? 'info' : 'secondary'} className="text-[10px]">
                {translateRoleCode(role, locale)}
              </Badge>
            ))}
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">{zh ? '普通成员' : 'member'}</span>
        ),
    },
    {
      id: 'balance',
      header: locale === 'zh' ? '可用积分' : 'Credits',
      className: 'text-right tabular-nums font-medium',
      headerClassName: 'text-right',
      cell: row => row.balance.toLocaleString(),
    },
    {
      id: 'spend',
      header: locale === 'zh' ? '实付订单' : 'Paid Orders',
      className: 'text-right tabular-nums',
      headerClassName: 'text-right',
      cell: row =>
        row.paidOrders > 0 ? (
          <span>
            {row.paidOrders} ({formatMoney(row.paidMinor, row.paidCurrency || 'USD', locale)})
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">0</span>
        ),
    },
    {
      id: 'attribution',
      header: locale === 'zh' ? '首触归因' : 'First Touch',
      cell: row => (
        <span className="text-xs text-muted-foreground">
          {[row.attribution.utmSource || (zh ? '直接访问' : 'direct'), row.attribution.country].filter(Boolean).join(' · ')}
        </span>
      ),
    },
    {
      id: 'created',
      header: locale === 'zh' ? '注册时间' : 'Joined',
      className: 'text-xs text-muted-foreground tabular-nums',
      cell: row => formatEpoch(row.createdAt, locale),
    },
  ]

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">{t('users.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('users.subtitle')}</p>
      </div>

      <DataTable
        columns={columns}
        rows={usersQuery.data?.items ?? []}
        getRowId={row => row.userId}
        total={usersQuery.data?.total ?? 0}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        searchValue={search}
        onSearchChange={next => {
          setSearch(next)
          setPage(1)
        }}
        searchPlaceholder={locale === 'zh' ? '搜索用户 ID、昵称或精确邮箱…' : 'Search ID, name, or email…'}
        isLoading={usersQuery.isLoading}
        isFetching={usersQuery.isFetching}
        onRowClick={row => void navigate({ to: '/admin/users/$id', params: { id: row.userId } })}
        toolbarExtra={
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              size="sm"
              aria-label={zh ? '按状态筛选' : 'Filter by status'}
              wrapperClassName="w-32"
              value={status}
              onChange={e => {
                setStatus(e.target.value as 'all' | 'active' | 'banned' | 'deleted')
                setPage(1)
              }}
            >
              <option value="all">{locale === 'zh' ? '全部状态' : 'All Statuses'}</option>
              <option value="active">{locale === 'zh' ? '正常' : 'Active'}</option>
              <option value="banned">{locale === 'zh' ? '已封禁' : 'Banned'}</option>
              <option value="deleted">{locale === 'zh' ? '已删除' : 'Deleted'}</option>
            </NativeSelect>

            {canReadRoles && (rolesQuery.data?.roles?.length ?? 0) > 0 ? (
              <NativeSelect
                size="sm"
                aria-label={zh ? '按管理角色筛选' : 'Filter by admin role'}
                wrapperClassName="w-40"
                value={role}
                onChange={e => {
                  setRole(e.target.value)
                  setPage(1)
                }}
              >
                <option value="__ALL__">{locale === 'zh' ? '全部角色' : 'All Roles'}</option>
                {(rolesQuery.data?.roles ?? [])
                  .filter(item => item.status === 'active')
                  .map(item => (
                    <option key={`role-${item.id}`} value={item.code}>
                      {translateRoleCode(item.code, locale)}
                    </option>
                  ))}
              </NativeSelect>
            ) : null}

            <NativeSelect
              size="sm"
              aria-label={zh ? '每页显示条数' : 'Items per page'}
              wrapperClassName="w-28"
              value={String(pageSize)}
              onChange={e => {
                const next = Number(e.target.value)
                setPageSize(next === 50 || next === 100 ? next : 20)
                setPage(1)
              }}
            >
              {[20, 50, 100].map(size => (
                <option key={`ps-${size}`} value={String(size)}>
                  {size}
                </option>
              ))}
            </NativeSelect>

            <NativeSelect
              size="sm"
              aria-label={zh ? '按来源渠道筛选' : 'Filter by UTM source'}
              wrapperClassName="w-36"
              value={utmSource}
              onChange={e => {
                setUtmSource(e.target.value)
                setPage(1)
              }}
            >
              <option value="__ALL__">{locale === 'zh' ? '全部来源' : 'All Sources'}</option>
              {(sourcesQuery.data?.utmSources ?? []).map(s => (
                <option key={`src-${s.value || '__direct__'}`} value={s.value}>
                  {s.value || (zh ? '直接访问' : '(Direct)')} ({s.count})
                </option>
              ))}
            </NativeSelect>
          </div>
        }
      />
    </div>
  )
}
