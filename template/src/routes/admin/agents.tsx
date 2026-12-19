import { createFileRoute, useNavigate, useRouterState } from '@tanstack/react-router'
import { Bot, Link2, ListChecks, ShieldAlert, ShieldCheck } from 'lucide-react'
import { AgentsTab } from '../../admin/ui/agents/AgentsTab'
import { ApprovalsTab } from '../../admin/ui/agents/ApprovalsTab'
import { AuditTab } from '../../admin/ui/agents/AuditTab'
import { ConnectTab } from '../../admin/ui/agents/ConnectTab'
import { hasAdminCapability } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { useAdminLocale } from '../../admin/ui/i18n'
import { EmptyState } from '../../components/patterns/EmptyState'
import { Badge } from '../../components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs'

export const Route = createFileRoute('/admin/agents')({
  validateSearch: (search: Record<string, unknown>): { tab?: string; proposal?: string; id?: string } => ({
    tab: typeof search.tab === 'string' && search.tab ? search.tab : undefined,
    proposal: typeof search.proposal === 'string' && search.proposal ? search.proposal : undefined,
    id: typeof search.id === 'string' && search.id ? search.id : undefined,
  }),
  component: AdminAgentsPage,
})

type AgentTab = 'agents' | 'connect' | 'approvals' | 'audit'
const VALID_TABS = new Set<AgentTab>(['agents', 'connect', 'approvals', 'audit'])

function resolveTab(searchStr: string): AgentTab {
  const raw = new URLSearchParams(searchStr).get('tab')
  return raw && VALID_TABS.has(raw as AgentTab) ? (raw as AgentTab) : 'agents'
}

function AdminAgentsPage() {
  const navigate = useNavigate()
  const searchStr = useRouterState({ select: state => state.location.searchStr })
  const { session } = useAdminSession()
  const { locale, t } = useAdminLocale()
  const zh = locale === 'zh'

  const activeTab = resolveTab(searchStr)
  const pendingApprovals = session.badges.pendingApprovals ?? 0
  const canAccess =
    session.principal.kind !== 'admin_agent' &&
    (hasAdminCapability(session, 'admin.agents.manage') || hasAdminCapability(session, 'admin.approvals.decide'))

  function handleTabChange(next: string) {
    const tab = VALID_TABS.has(next as AgentTab) ? (next as AgentTab) : 'agents'
    void navigate({
      to: '/admin/agents',
      search: prev => ({ ...prev, tab }),
      replace: true,
      resetScroll: false,
    })
  }

  if (!session.canPersist || session.humanControlPlaneEnabled === false) {
    return (
      <div className="space-y-5">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">{t('agents.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('agents.subtitle')}</p>
        </div>
        <EmptyState
          icon={Bot}
          title={zh ? '当前环境未启用 Agent 控制面' : 'Control Plane Unavailable in This Environment'}
          description={
            zh
              ? 'Agent 控制面需要绑定 Commerce D1 数据库，且运行环境未开启 DEMO_MODE=true。'
              : 'Admin console requires a bound Commerce D1 database with DEMO_MODE=false.'
          }
        />
      </div>
    )
  }

  if (!canAccess) {
    return (
      <div className="space-y-5">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">{t('agents.title')}</h1>
        </div>
        <EmptyState
          icon={ShieldAlert}
          title={zh ? '需要人类管理员权限' : 'Human Administrator Permission Required'}
          description={
            zh
              ? '只有持有 admin.agents.manage 或 admin.approvals.decide 权限的人类管理员可查看 Agent 凭据与审批队列。'
              : 'Only human administrators with admin.agents.manage or admin.approvals.decide may access Agent credentials and approval queues.'
          }
        />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">{t('agents.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('agents.subtitle')}</p>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={value => handleTabChange(String(value))}>
        <TabsList className="h-auto flex-wrap gap-1">
          <TabsTrigger value="agents" className="min-h-9">
            <Bot className="size-3.5" aria-hidden="true" />
            {zh ? 'Agent 账号' : 'Agents'}
          </TabsTrigger>
          <TabsTrigger value="connect" className="min-h-9">
            <Link2 className="size-3.5" aria-hidden="true" />
            {zh ? '接入指南' : 'Connect'}
          </TabsTrigger>
          <TabsTrigger value="approvals" className="min-h-9">
            <ShieldCheck className="size-3.5" aria-hidden="true" />
            {zh ? '审批队列' : 'Approvals'}
            {pendingApprovals > 0 ? (
              <Badge variant="destructive" className="ml-0.5 h-4 px-1.5 text-[10px] tabular-nums">
                {pendingApprovals}
              </Badge>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="audit" className="min-h-9">
            <ListChecks className="size-3.5" aria-hidden="true" />
            {zh ? '执行审计' : 'Audit'}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="agents" className="pt-2">
          <AgentsTab />
        </TabsContent>
        <TabsContent value="connect" className="pt-2">
          <ConnectTab />
        </TabsContent>
        <TabsContent value="approvals" className="pt-2">
          <ApprovalsTab />
        </TabsContent>
        <TabsContent value="audit" className="pt-2">
          <AuditTab />
        </TabsContent>
      </Tabs>
    </div>
  )
}
