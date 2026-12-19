import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  Bot,
  KeyRound,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  X,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { matchPermission } from '../../control-plane/ceiling'
import type { AdminAgentPolicy } from '../../control-plane/contracts'
import { adminFetch, formatEpoch, hasAdminCapability } from '../api'
import { useAdminSession } from '../context'
import { useAdminLocale } from '../i18n'
import { permResourceLabel } from '../perm-zh'
import { ConfirmDialog, useConfirm } from '../../../components/patterns/ConfirmDialog'
import { CopyButton } from '../../../components/patterns/CopyButton'
import { EmptyState } from '../../../components/patterns/EmptyState'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog'
import { Input } from '../../../components/ui/input'
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '../../../components/ui/sheet'
import { NativeSelect } from '../../../components/ui/native-select'
import { Skeleton } from '../../../components/ui/skeleton'
import {
  groupCapabilitiesByDomain,
  type AdminAgentKeyItem,
  type AdminAgentSummaryItem,
  type AgentsListResponse,
} from './types'

interface AgentFormState {
  readonly mode: 'create' | 'edit'
  readonly agentId?: string
  readonly name: string
  readonly description: string
  readonly capabilities: string[]
  readonly policy: AdminAgentPolicy
}

const FALLBACK_POLICY: AdminAgentPolicy = {
  maxCreditsPerAdjust: 500,
  maxCreditsPerDay: 2000,
  maxBansPerHour: 3,
  readRateLimitPerMin: 120,
  writeRateLimitPerMin: 20,
  requireApprovalFor: ['orders.refund', 'users.plan.grant', 'reviews.resolve', 'settings.update'],
  approvalTtlSeconds: 86_400,
  readOnlyMode: false,
}

export function AgentsTab() {
  const queryClient = useQueryClient()
  const { session, refreshSession } = useAdminSession()
  const { locale, t } = useAdminLocale()
  const zh = locale === 'zh'
  const { confirm, confirmDialog } = useConfirm()
  const canManage = hasAdminCapability(session, 'admin.agents.manage')
  const callerCaps = useMemo(() => new Set(session.principal.capabilities), [session.principal.capabilities])

  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null)
  const [formState, setFormState] = useState<AgentFormState | null>(null)
  const [formBaseline, setFormBaseline] = useState('')
  const [issueDialogAgent, setIssueDialogAgent] = useState<AdminAgentSummaryItem | null>(null)
  const [keyLabel, setKeyLabel] = useState('')
  const [keyExpiryDays, setKeyExpiryDays] = useState('90')
  const [issuedSecret, setIssuedSecret] = useState<{ rawKey: string; label: string; agentName: string } | null>(null)
  const [secretCopied, setSecretCopied] = useState(false)
  const [revokeTarget, setRevokeTarget] = useState<{ agentId: string; key: AdminAgentKeyItem } | null>(null)
  const [toggleTarget, setToggleTarget] = useState<{ agent: AdminAgentSummaryItem; action: 'disable' | 'enable' } | null>(
    null,
  )

  const agentsQuery = useQuery({
    queryKey: ['owner-admin-agents'],
    queryFn: () => adminFetch<AgentsListResponse>('/api/owner/agents'),
    enabled: canManage,
  })

  const opsCatalogQuery = useQuery({
    queryKey: ['owner-agent-operations-for-policy'],
    queryFn: () =>
      adminFetch<{
        operations: ReadonlyArray<{ id: string; mode: 'read' | 'write'; summary: string }>
      }>('/api/owner/agent/operations'),
    enabled: formState !== null,
    staleTime: 60_000,
  })

  const writeOperationOptions = useMemo(() => {
    return (opsCatalogQuery.data?.operations ?? []).filter(op => op.mode === 'write')
  }, [opsCatalogQuery.data?.operations])

  const agents = agentsQuery.data?.items ?? []
  const knownCapabilities = agentsQuery.data?.knownCapabilities ?? []
  const templates = agentsQuery.data?.templates ?? []
  const defaultPolicy = agentsQuery.data?.defaultPolicy ?? FALLBACK_POLICY
  const groupedCapabilities = useMemo(
    () => groupCapabilitiesByDomain(knownCapabilities.filter(c => c !== '*')),
    [knownCapabilities],
  )

  const activeAgent = agents.find(item => item.id === selectedAgentId) ?? agents[0] ?? null

  const keysQuery = useQuery({
    queryKey: ['owner-admin-agent-keys', activeAgent?.id],
    queryFn: () =>
      adminFetch<{ items: AdminAgentKeyItem[] }>(
        `/api/owner/agents/${encodeURIComponent(activeAgent!.id)}/keys`,
      ),
    enabled: canManage && Boolean(activeAgent?.id),
  })

  const nowSec = keysQuery.dataUpdatedAt > 0 ? Math.floor(keysQuery.dataUpdatedAt / 1000) : null

  const saveAgentMutation = useMutation({
    mutationFn: async (draft: AgentFormState) => {
      const payload = {
        name: draft.name.trim(),
        description: draft.description.trim(),
        capabilities: draft.capabilities,
        policy: draft.policy,
      }
      if (draft.mode === 'create') {
        return adminFetch<{ ok: true; agent: AdminAgentSummaryItem }>('/api/owner/agents', {
          method: 'POST',
          body: payload,
        })
      }
      return adminFetch<{ ok: true; agent: AdminAgentSummaryItem }>(
        `/api/owner/agents/${encodeURIComponent(draft.agentId!)}`,
        {
          method: 'PATCH',
          body: payload,
        },
      )
    },
    onSuccess: async res => {
      toast.success(
        formState?.mode === 'create'
          ? (zh ? 'Agent 服务账号已创建' : 'Admin Agent created')
          : (zh ? 'Agent 策略与权限已保存' : 'Admin Agent updated'),
      )
      setSelectedAgentId(res.agent.id)
      setFormState(null)
      await queryClient.invalidateQueries({ queryKey: ['owner-admin-agents'] })
    },
    onError: err => toast.error(err.message),
  })

  const issueKeyMutation = useMutation({
    mutationFn: async (input: { agentId: string; label: string; expiresInDays: number | null }) =>
      adminFetch<{ ok: true; rawKey: string; key: AdminAgentKeyItem }>(
        `/api/owner/agents/${encodeURIComponent(input.agentId)}/keys`,
        {
          method: 'POST',
          body: { label: input.label, expiresInDays: input.expiresInDays },
        },
      ),
    onSuccess: async (res, vars) => {
      const agentName = issueDialogAgent?.name ?? vars.agentId
      setSecretCopied(false)
      setIssuedSecret({ rawKey: res.rawKey, label: res.key.label, agentName })
      setIssueDialogAgent(null)
      setKeyLabel('')
      setKeyExpiryDays('90')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['owner-admin-agents'] }),
        queryClient.invalidateQueries({ queryKey: ['owner-admin-agent-keys', vars.agentId] }),
      ])
    },
    onError: err => toast.error(err.message),
  })

  const revokeKeyMutation = useMutation({
    mutationFn: async (input: { agentId: string; keyId: string; reason: string }) =>
      adminFetch(
        `/api/owner/agents/${encodeURIComponent(input.agentId)}/keys/${encodeURIComponent(input.keyId)}/revoke`,
        {
          method: 'POST',
          body: { reason: input.reason },
        },
      ),
    onSuccess: async (_res, vars) => {
      toast.success(zh ? 'API 密钥已撤销，立即失效' : 'Agent key revoked')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['owner-admin-agents'] }),
        queryClient.invalidateQueries({ queryKey: ['owner-admin-agent-keys', vars.agentId] }),
      ])
    },
    onError: err => toast.error(err.message),
  })

  const toggleAgentMutation = useMutation({
    mutationFn: async (input: { agentId: string; action: 'disable' | 'enable'; reason: string }) =>
      adminFetch(`/api/owner/agents/${encodeURIComponent(input.agentId)}/${input.action}`, {
        method: 'POST',
        body: { reason: input.reason },
      }),
    onSuccess: async (_res, vars) => {
      toast.success(
        vars.action === 'disable'
          ? (zh ? 'Agent 已停用，其全部活跃密钥已同步吊销' : 'Agent disabled and active keys revoked')
          : (zh ? 'Agent 已重新启用' : 'Agent re-enabled'),
      )
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['owner-admin-agents'] }),
        queryClient.invalidateQueries({ queryKey: ['owner-admin-agent-keys', vars.agentId] }),
        queryClient.invalidateQueries({ queryKey: ['owner-admin-approvals'] }),
        refreshSession(),
      ])
    },
    onError: err => toast.error(err.message),
  })

  function openForm(next: AgentFormState) {
    setFormBaseline(JSON.stringify(next))
    setFormState(next)
  }

  function openCreateSheet() {
    const firstTemplate = templates.find(tpl => tpl.id === 'readonly_cmo') ?? templates[0]
    const initialCaps = (firstTemplate?.capabilities ?? ['admin.analytics.read']).filter(cap =>
      matchPermission(cap, callerCaps),
    )
    const fallbackCap =
      initialCaps.length > 0
        ? initialCaps
        : knownCapabilities.filter(cap => matchPermission(cap, callerCaps) && cap !== '*').slice(0, 1)
    openForm({
      mode: 'create',
      name: '',
      description: '',
      capabilities: fallbackCap,
      policy: { ...defaultPolicy, requireApprovalFor: [...(firstTemplate?.policy?.requireApprovalFor ?? defaultPolicy.requireApprovalFor)], ...(firstTemplate?.policy ?? {}) },
    })
  }

  function openEditSheet(agent: AdminAgentSummaryItem) {
    openForm({
      mode: 'edit',
      agentId: agent.id,
      name: agent.name,
      description: agent.description,
      capabilities: [...agent.capabilities],
      policy: { ...agent.policy, requireApprovalFor: [...agent.policy.requireApprovalFor] },
    })
  }

  async function requestCloseSheet() {
    if (!formState) return
    if (saveAgentMutation.isPending) return
    if (JSON.stringify(formState) !== formBaseline) {
      const res = await confirm({
        title: zh ? '放弃未保存的 Agent 配置修改？' : 'Discard unsaved Agent changes?',
        description: zh ? '策略表单中有尚未保存的调整，关闭后将全部丢失。' : 'Closing now will discard unsaved policy edits.',
        confirmLabel: zh ? '放弃修改并关闭' : 'Discard & Close',
        destructive: true,
      })
      if (!res.confirmed) return
    }
    setFormState(null)
  }

  function applyTemplate(templateId: string) {
    const tpl = templates.find(item => item.id === templateId)
    if (!tpl || !formState) return
    const filtered = tpl.capabilities.filter(cap => matchPermission(cap, callerCaps))
    setFormState({
      ...formState,
      capabilities: filtered,
      policy: {
        ...defaultPolicy,
        ...tpl.policy,
        requireApprovalFor: [...(tpl.policy.requireApprovalFor ?? defaultPolicy.requireApprovalFor)],
      },
    })
  }

  function toggleCapability(cap: string) {
    if (!formState) return
    const exists = formState.capabilities.includes(cap)
    const next = exists ? formState.capabilities.filter(c => c !== cap) : [...formState.capabilities, cap]
    setFormState({ ...formState, capabilities: next })
  }

  function updatePolicy(patch: Partial<AdminAgentPolicy>) {
    if (!formState) return
    setFormState({
      ...formState,
      policy: { ...formState.policy, ...patch },
    })
  }

  function toggleApprovalOp(opId: string) {
    if (!formState) return
    const list = formState.policy.requireApprovalFor
    const next = list.includes(opId) ? list.filter(item => item !== opId) : [...list, opId]
    updatePolicy({ requireApprovalFor: next })
  }

  const sheetDirty = formState !== null && JSON.stringify(formState) !== formBaseline

  if (!canManage) {
    return (
      <EmptyState
        icon={ShieldOff}
        title={zh ? 'Agent 管理受限' : 'Agent Management Restricted'}
        description={
          zh
            ? '当前账号未持有 admin.agents.manage 权限。请联系站主配置 Agent 服务账号与 API 密钥。'
            : 'Your account does not hold the admin.agents.manage capability. Contact the site owner to configure Admin Agents and API keys.'
        }
      />
    )
  }

  if (agentsQuery.isLoading) {
    return <Skeleton className="h-72 rounded-2xl" />
  }

  const templateNameZh: Record<string, string> = {
    readonly_cmo: '只读增长分析（CMO）',
    support_ops: '客服工单协助',
    guarded_billing: '受控账务运维',
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {zh
            ? '独立于客户身份的专用服务账号。为保留完整审计链，Agent 仅支持软停用而非物理删除。'
            : 'Dedicated service accounts isolated from customer identities. Agents can only be soft-disabled to preserve immutable audit history.'}
        </p>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5"
            onClick={() => void agentsQuery.refetch()}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            {zh ? '刷新' : 'Refresh'}
          </Button>
          <Button type="button" size="sm" className="gap-1.5" onClick={openCreateSheet}>
            <Plus className="size-4" aria-hidden="true" />
            {zh ? '新建 Agent' : 'New Agent'}
          </Button>
        </div>
      </div>

      {agents.length === 0 ? (
        <EmptyState
          icon={Bot}
          title={zh ? '尚未创建任何 Admin Agent' : 'No Admin Agents Yet'}
          description={
            zh
              ? '创建一个权限受限的服务账号（例如只读增长分析师或受审批护栏保护的客服助手），签发独立的 a7s_adm_ 密钥。'
              : 'Create a scoped service account (for example, a read-only growth analyst or a guarded support agent) to issue an a7s_adm_ key.'
          }
          action={
            <Button type="button" size="sm" className="gap-1.5" onClick={openCreateSheet}>
              <Plus className="size-4" aria-hidden="true" />
              {zh ? '创建第一个 Agent' : 'Create First Agent'}
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
          {/* Left: Agent Roster */}
          <div className="space-y-2.5 lg:max-h-[calc(100dvh-12rem)] lg:overflow-y-auto lg:pr-1">
            {agents.map(agent => {
              const selected = activeAgent?.id === agent.id
              const disabled = agent.disabledAt !== null
              return (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => setSelectedAgentId(agent.id)}
                  className={
                    selected
                      ? 'flex w-full flex-col gap-2 rounded-[var(--radius-card)] bg-card p-3.5 text-left ring-2 ring-ring shadow-xs transition-shadow'
                      : 'flex w-full flex-col gap-2 rounded-[var(--radius-card)] bg-card/75 p-3.5 text-left ring-1 ring-foreground/8 hover:bg-card transition-colors'
                  }
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                        <span
                          aria-hidden="true"
                          className={
                            disabled
                              ? 'size-1.5 shrink-0 rounded-full bg-muted-foreground/40'
                              : agent.policy.readOnlyMode
                                ? 'size-1.5 shrink-0 rounded-full bg-warning'
                                : 'size-1.5 shrink-0 rounded-full bg-success'
                          }
                        />
                        <Bot className="size-3.5 shrink-0 text-primary-ink" aria-hidden="true" />
                        <span className="truncate">{agent.name}</span>
                      </div>
                      {agent.description ? (
                        <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{agent.description}</p>
                      ) : null}
                    </div>
                    <Badge variant={disabled ? 'outline' : 'secondary'} className="shrink-0 text-[11px]">
                      {disabled ? (zh ? '已停用' : 'Disabled') : agent.policy.readOnlyMode ? (zh ? '只读' : 'Read-Only') : (zh ? '生效中' : 'Active')}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>{agent.capabilities.length} {zh ? '项权限' : 'caps'}</span>
                      <span>{agent.activeKeyCount} {zh ? '把活跃密钥' : 'active keys'}</span>
                    </div>
                    {agent.pendingApprovalCount > 0 ? (
                      <Badge variant="warning" className="h-4 px-1.5 text-[11px] leading-none tabular-nums">
                        {agent.pendingApprovalCount} {zh ? '待审批' : 'pending'}
                      </Badge>
                    ) : null}
                  </div>
                </button>
              )
            })}
          </div>

          {/* Right: Agent Detail, Policy & Keys */}
          {activeAgent ? (
            <div className="min-w-0 space-y-5">
              <Card>
                <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle className="text-base">{activeAgent.name}</CardTitle>
                      <Badge variant={activeAgent.disabledAt ? 'destructive' : 'default'} className="text-[10px]">
                        {activeAgent.disabledAt ? (zh ? '已软停用' : 'Soft-Disabled') : (zh ? '生效中' : 'Active')}
                      </Badge>
                      {activeAgent.policy.readOnlyMode ? (
                        <Badge variant="secondary" className="text-[10px]">
                          {zh ? '只读模式' : 'Read-Only Mode'}
                        </Badge>
                      ) : null}
                      {activeAgent.capabilities.length === 0 ? (
                        <Badge variant="warning" className="text-[10px]">
                          {zh ? '0 项权限' : '0 permissions'}
                        </Badge>
                      ) : null}
                    </div>
                    <CardDescription>
                      {activeAgent.description || (zh ? '受限范围的自动化运维服务主体。' : 'Scoped administrative automation principal.')}
                    </CardDescription>
                    <div className="flex flex-wrap items-center gap-3 pt-1 font-mono text-[11px] text-muted-foreground">
                      <span>ID: {activeAgent.id}</span>
                      <span>{zh ? '创建于' : 'Created'}: {formatEpoch(activeAgent.createdAt, locale)}</span>
                      <span>{zh ? '最近使用' : 'Last used'}: {formatEpoch(activeAgent.lastUsedAt, locale)}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="gap-1.5"
                      onClick={() => openEditSheet(activeAgent)}
                    >
                      <Pencil className="size-3.5" aria-hidden="true" />
                      {zh ? '编辑策略' : 'Edit Policy'}
                    </Button>
                    {activeAgent.disabledAt === null ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="gap-1.5 text-destructive-ink hover:text-destructive-ink"
                        onClick={() => setToggleTarget({ agent: activeAgent, action: 'disable' })}
                      >
                        <Power className="size-3.5" aria-hidden="true" />
                        {zh ? '停用' : 'Disable'}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="gap-1.5"
                        onClick={() => setToggleTarget({ agent: activeAgent, action: 'enable' })}
                      >
                        <ShieldCheck className="size-3.5" aria-hidden="true" />
                        {zh ? '重新启用' : 'Re-enable'}
                      </Button>
                    )}
                  </div>
                </CardHeader>

                <CardContent className="space-y-4">
                  {activeAgent.disabledAt ? (
                    <div className="rounded-xl border border-destructive/25 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive-ink">
                      {zh ? '已于' : 'Disabled on'} {formatEpoch(activeAgent.disabledAt, locale)} {zh ? '由' : 'by'}{' '}
                      <code className="font-mono">{activeAgent.disabledBy ?? 'owner'}</code>
                      {activeAgent.disableReason ? ` — ${activeAgent.disableReason}` : ''} {zh ? '停用' : ''}
                    </div>
                  ) : null}

                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-xl bg-muted/40 p-3 ring-1 ring-foreground/6">
                      <div className="text-[11px] text-muted-foreground">{zh ? '单次最大积分调整' : 'Max Credits / Adjust'}</div>
                      <div className="mt-1 font-mono text-sm font-semibold text-foreground tabular-nums">
                        {activeAgent.policy.maxCreditsPerAdjust}
                      </div>
                    </div>
                    <div className="rounded-xl bg-muted/40 p-3 ring-1 ring-foreground/6">
                      <div className="text-[11px] text-muted-foreground">{zh ? '24h 最大积分调整' : 'Max Credits / 24h'}</div>
                      <div className="mt-1 font-mono text-sm font-semibold text-foreground tabular-nums">
                        {activeAgent.policy.maxCreditsPerDay}
                      </div>
                    </div>
                    <div className="rounded-xl bg-muted/40 p-3 ring-1 ring-foreground/6">
                      <div className="text-[11px] text-muted-foreground">{zh ? '每小时最大封禁数' : 'Max Bans / Hour'}</div>
                      <div className="mt-1 font-mono text-sm font-semibold text-foreground tabular-nums">
                        {activeAgent.policy.maxBansPerHour}
                      </div>
                    </div>
                    <div className="rounded-xl bg-muted/40 p-3 ring-1 ring-foreground/6">
                      <div className="text-[11px] text-muted-foreground">{zh ? '限速（读 / 写 rpm）' : 'Rate Limit (R / W)'}</div>
                      <div className="mt-1 font-mono text-sm font-semibold text-foreground tabular-nums">
                        {activeAgent.policy.readRateLimitPerMin} / {activeAgent.policy.writeRateLimitPerMin} rpm
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs font-medium text-muted-foreground">
                      {zh ? '审批触发清单（requireApprovalFor）' : 'Approval Required For (requireApprovalFor)'}{' '}
                      <span className="font-mono">({activeAgent.policy.requireApprovalFor.length})</span>
                    </div>
                    {activeAgent.policy.requireApprovalFor.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {activeAgent.policy.requireApprovalFor.map(op => (
                          <Badge key={op} variant="warning" className="font-mono text-[10px]">{op}</Badge>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">{zh ? '未额外指定需审批的操作（仍受风险等级与配额规则约束）。' : 'No extra operation IDs pinned beyond built-in risk rules.'}</p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-muted-foreground">
                      {zh ? `已授予显式权限（${activeAgent.capabilities.length}）` : `Granted Explicit Capabilities (${activeAgent.capabilities.length})`}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeAgent.capabilities.map(cap => (
                        <Badge key={cap} variant="secondary" className="font-mono text-[11px]">
                          {cap}
                        </Badge>
                      ))}
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Keys Card */}
              <Card>
                <CardHeader className="flex flex-row items-center justify-between gap-3">
                  <div>
                    <CardTitle className="text-base">{zh ? 'API 密钥（仅存储哈希）' : 'API Keys (Hash-Only)'}</CardTitle>
                    <CardDescription>
                      {zh ? (
                        <>以 <code className="font-mono">a7s_adm_</code> 为前缀的 Bearer 凭据，明文仅在签发时展示一次。</>
                      ) : (
                        <>Bearer credentials prefixed with <code className="font-mono">a7s_adm_</code>. Plaintext is shown once at issuance.</>
                      )}
                    </CardDescription>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    className="shrink-0 gap-1.5"
                    disabled={activeAgent.disabledAt !== null}
                    onClick={() => {
                      setIssueDialogAgent(activeAgent)
                      setKeyLabel(`${activeAgent.name} Key`)
                      setKeyExpiryDays('90')
                    }}
                  >
                    <KeyRound className="size-3.5" aria-hidden="true" />
                    {zh ? '签发密钥' : 'Issue Key'}
                  </Button>
                </CardHeader>
                <CardContent>
                  {keysQuery.isLoading ? (
                    <Skeleton className="h-24 rounded-xl" />
                  ) : (keysQuery.data?.items.length ?? 0) === 0 ? (
                    <p className="rounded-xl bg-muted/30 px-4 py-6 text-center text-xs text-muted-foreground">
                      {zh ? '该 Agent 尚未签发任何 API 密钥。' : 'No API keys issued for this Agent yet.'}
                    </p>
                  ) : (
                    <div className="divide-y divide-border/70 rounded-xl ring-1 ring-foreground/8">
                      {(keysQuery.data?.items ?? []).map(item => {
                        const isRevoked = item.revokedAt !== null
                        const isExpired =
                          !isRevoked && item.expiresAt !== null && nowSec !== null && item.expiresAt <= nowSec
                        return (
                          <div
                            key={item.id}
                            className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium text-foreground">{item.label}</span>
                                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                                  {item.keyPrefix}…
                                </code>
                                {isRevoked ? (
                                  <Badge variant="outline" className="text-[10px]">
                                    {zh ? '已撤销' : 'Revoked'}
                                  </Badge>
                                ) : isExpired ? (
                                  <Badge variant="outline" className="text-[10px]">
                                    {zh ? '已过期' : 'Expired'}
                                  </Badge>
                                ) : (
                                  <Badge variant="secondary" className="text-[10px]">
                                    {zh ? '有效' : 'Active'}
                                  </Badge>
                                )}
                              </div>
                              <div className="flex flex-wrap gap-x-3 text-[11px] text-muted-foreground tabular-nums">
                                <span>{zh ? '签发' : 'Issued'} {formatEpoch(item.createdAt, locale)}</span>
                                <span>
                                  {zh ? '到期' : 'Expires'} {item.expiresAt ? formatEpoch(item.expiresAt, locale) : (zh ? '永不过期' : 'Never')}
                                </span>
                                <span>{zh ? '最近使用' : 'Last used'} {formatEpoch(item.lastUsedAt, locale)}</span>
                              </div>
                            </div>
                            {!isRevoked ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs text-destructive-ink hover:text-destructive-ink"
                                onClick={() => setRevokeTarget({ agentId: activeAgent.id, key: item })}
                              >
                                {zh ? '撤销' : 'Revoke'}
                              </Button>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          ) : null}
        </div>
      )}

      {/* Create / Edit Agent Slide-Over Sheet with sticky footer & requireApprovalFor */}
      <Sheet open={formState !== null} onOpenChange={open => { if (!open) void requestCloseSheet() }}>
        <SheetContent side="right" className="w-[min(38rem,95vw)] gap-0 overflow-hidden p-0">
          <SheetHeader className="shrink-0 border-b border-border/70 px-5 py-4">
            <SheetTitle>{formState?.mode === 'create' ? (zh ? '新建 Admin Agent' : 'Create Admin Agent') : (zh ? '编辑 Admin Agent' : 'Edit Admin Agent')}</SheetTitle>
            <SheetDescription>
              {zh
                ? '在你的权限天花板范围内授予显式能力并设置配额护栏。通配符 * 与 human_only 操作不会出现在可选项中。'
                : 'Grant explicit capabilities within your permission ceiling and set safety guardrails. Wildcards and human_only actions are forbidden.'}
            </SheetDescription>
          </SheetHeader>

          {formState ? (
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
              {sheetDirty ? (
                <div className="text-right text-[11px] text-muted-foreground">{zh ? '● 表单有未保存修改' : '● Unsaved form edits'}</div>
              ) : null}
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <label htmlFor="agent-name" className="text-xs font-medium text-foreground">
                    {zh ? 'Agent 名称' : 'Agent Name'}
                  </label>
                  <Input
                    id="agent-name"
                    value={formState.name}
                    onChange={e => setFormState({ ...formState, name: e.target.value })}
                    placeholder={zh ? '例如：增长运营分析助手' : 'e.g. Growth Ops Analyst'}
                    maxLength={80}
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="agent-desc" className="text-xs font-medium text-foreground">
                    {zh ? '用途说明' : 'Description'}
                  </label>
                  <Input
                    id="agent-desc"
                    value={formState.description}
                    onChange={e => setFormState({ ...formState, description: e.target.value })}
                    placeholder={zh ? '例如：读取运行健康度与 A7s 漏斗数据，每周生成增长提案' : 'Reads ops health and A7s funnel for weekly growth proposals'}
                    maxLength={300}
                  />
                </div>
              </div>

              {templates.length > 0 ? (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-foreground">{zh ? '快捷权限模板' : 'Quick Capability Templates'}</div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {templates.map(tpl => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => applyTemplate(tpl.id)}
                        className="rounded-xl bg-muted/40 p-2.5 text-left ring-1 ring-foreground/8 hover:bg-muted transition-colors"
                      >
                        <div className="text-xs font-semibold text-foreground">{zh ? (templateNameZh[tpl.id] ?? tpl.name) : tpl.name}</div>
                        <div className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
                          {tpl.description}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Policy Guardrails */}
              <div className="space-y-3 rounded-xl bg-muted/25 p-3.5 ring-1 ring-foreground/8">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">{zh ? '执行安全护栏' : 'Execution Guardrails'}</span>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                    <input
                      type="checkbox"
                      checked={formState.policy.readOnlyMode}
                      onChange={e => updatePolicy({ readOnlyMode: e.target.checked })}
                      className="size-4 rounded border-input accent-primary"
                    />
                    {zh ? '只读模式（禁止一切写操作）' : 'Read-only mode'}
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="pol-max-credit-adj" className="text-[11px] text-muted-foreground">
                      {zh ? '单次最大积分调整' : 'Max Credits / Adjust'}
                    </label>
                    <Input
                      id="pol-max-credit-adj"
                      type="number"
                      min={0}
                      max={100000}
                      value={formState.policy.maxCreditsPerAdjust}
                      onChange={e =>
                        updatePolicy({ maxCreditsPerAdjust: Math.max(0, Number(e.target.value) || 0) })
                      }
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="pol-max-credit-day" className="text-[11px] text-muted-foreground">
                      {zh ? '24h 最大积分调整' : 'Max Credits / 24h'}
                    </label>
                    <Input
                      id="pol-max-credit-day"
                      type="number"
                      min={0}
                      max={500000}
                      value={formState.policy.maxCreditsPerDay}
                      onChange={e =>
                        updatePolicy({ maxCreditsPerDay: Math.max(0, Number(e.target.value) || 0) })
                      }
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="pol-max-bans" className="text-[11px] text-muted-foreground">
                      {zh ? '每小时最大封禁数' : 'Max Bans / Hour'}
                    </label>
                    <Input
                      id="pol-max-bans"
                      type="number"
                      min={0}
                      max={100}
                      value={formState.policy.maxBansPerHour}
                      onChange={e =>
                        updatePolicy({ maxBansPerHour: Math.max(0, Number(e.target.value) || 0) })
                      }
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="pol-read-rpm" className="text-[11px] text-muted-foreground">
                      {zh ? '读取限速 (rpm)' : 'Read Rate Limit (rpm)'}
                    </label>
                    <Input
                      id="pol-read-rpm"
                      type="number"
                      min={1}
                      max={600}
                      value={formState.policy.readRateLimitPerMin}
                      onChange={e =>
                        updatePolicy({ readRateLimitPerMin: Math.max(1, Number(e.target.value) || 1) })
                      }
                    />
                  </div>
                  <div className="col-span-2 space-y-1 sm:col-span-1">
                    <label htmlFor="pol-write-rpm" className="text-[11px] text-muted-foreground">
                      {zh ? '写入限速 (rpm)' : 'Write Rate Limit (rpm)'}
                    </label>
                    <Input
                      id="pol-write-rpm"
                      type="number"
                      min={1}
                      max={120}
                      value={formState.policy.writeRateLimitPerMin}
                      onChange={e =>
                        updatePolicy({ writeRateLimitPerMin: Math.max(1, Number(e.target.value) || 1) })
                      }
                    />
                  </div>
                </div>

                {/* requireApprovalFor multi-value editor */}
                <div className="space-y-2 rounded-lg bg-background/70 p-3 ring-1 ring-foreground/6">
                  <div className="text-xs font-medium text-foreground">
                    {zh ? '强制人工审批的操作（requireApprovalFor）' : 'Require Approval Operations (requireApprovalFor)'}
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {zh
                      ? '清单中的写操作即使金额与配额在护栏之内，也必须进入人工审批队列。在下方下拉框选择要加入或移除的操作编码。'
                      : 'Listed operations always queue for human approval even when within quota limits. Pick an operation below to add or remove it.'}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {formState.policy.requireApprovalFor.map(opId => (
                      <Badge key={opId} variant="warning" className="gap-1 pr-1 font-mono text-[10px]">
                        <span>{opId}</span>
                        <button
                          type="button"
                          aria-label={`${zh ? '移除审批项' : 'Remove approval rule'} ${opId}`}
                          onClick={() => toggleApprovalOp(opId)}
                          className="rounded p-0.5 hover:bg-foreground/10"
                        >
                          <X className="size-3" aria-hidden="true" />
                        </button>
                      </Badge>
                    ))}
                    {formState.policy.requireApprovalFor.length === 0 ? (
                      <span className="text-[11px] text-muted-foreground">{zh ? '（暂无额外指定项）' : '(None pinned)'}</span>
                    ) : null}
                  </div>
                  <NativeSelect
                    size="sm"
                    aria-label={zh ? '添加需要审批的操作' : 'Add operation requiring approval'}
                    value=""
                    onChange={e => {
                      const val = e.target.value
                      if (val && !formState.policy.requireApprovalFor.includes(val)) {
                        updatePolicy({ requireApprovalFor: [...formState.policy.requireApprovalFor, val] })
                      }
                    }}
                  >
                    <option value="">{zh ? '添加需审批的写操作…' : 'Add write operation to approval list…'}</option>
                    {writeOperationOptions.map(op => (
                      <option key={op.id} value={op.id} disabled={formState.policy.requireApprovalFor.includes(op.id)}>
                        {op.id} — {op.summary}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              </div>

              {/* Capabilities Matrix */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-foreground">
                    {zh ? `权限范围（已选 ${formState.capabilities.length} 项）` : `Capabilities (${formState.capabilities.length} selected)`}
                  </span>
                  {formState.capabilities.length > 0 ? (
                    <button
                      type="button"
                      className="text-[11px] text-muted-foreground hover:text-foreground"
                      onClick={() => setFormState({ ...formState, capabilities: [] })}
                    >
                      {zh ? '清空全部' : 'Clear all'}
                    </button>
                  ) : null}
                </div>

                {formState.capabilities.length === 0 ? (
                  <div role="alert" className="flex items-start gap-2 rounded-xl bg-warning/12 p-3 text-xs text-warning-ink ring-1 ring-warning/30">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <span>
                      {zh
                        ? '当前为 0 项权限配置：空权限 Agent 的密钥不会获得任何可调用工具，保存按钮已暂时锁定。请至少勾选 1 项权限，或点击上方快捷模板。'
                        : '0 permissions selected: an empty-scope Agent receives no callable tools. Select at least one capability or pick a template above to enable saving.'}
                    </span>
                  </div>
                ) : null}

                <div className="space-y-2.5">
                  {groupedCapabilities.map(([domain, caps]) => (
                    <div key={domain} className="rounded-xl bg-muted/20 p-3 ring-1 ring-foreground/6">
                      <div className="mb-2 flex items-center justify-between text-xs">
                        <span className="font-semibold text-foreground">{permResourceLabel(domain, locale)}</span>
                        <span className="font-mono text-[10px] text-muted-foreground">{domain}</span>
                      </div>
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {caps.map(cap => {
                          const checked = formState.capabilities.includes(cap)
                          const aboveCeiling = !matchPermission(cap, callerCaps)
                          return (
                            <label
                              key={cap}
                              className="flex items-center gap-2 rounded-lg bg-card px-2.5 py-1.5 text-xs ring-1 ring-foreground/6"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={aboveCeiling}
                                onChange={() => toggleCapability(cap)}
                                className="size-3.5 rounded border-input accent-primary"
                              />
                              <span className="truncate font-mono text-[11px] text-foreground" title={cap}>{cap}</span>
                            </label>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : null}

          <SheetFooter className="m-0 shrink-0 flex-row items-center justify-between gap-2 border-t border-border/80 bg-popover px-5 py-3">
            <span className="text-xs text-muted-foreground">
              {formState ? (
                formState.capabilities.length === 0 ? (
                  <span className="font-medium text-warning-ink">{zh ? '需至少 1 项权限' : 'Needs ≥1 permission'}</span>
                ) : (
                  zh ? `已选 ${formState.capabilities.length} 项权限` : `${formState.capabilities.length} permissions`
                )
              ) : null}
            </span>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" onClick={() => void requestCloseSheet()} disabled={saveAgentMutation.isPending}>
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                disabled={
                  !formState ||
                  formState.name.trim().length < 2 ||
                  formState.capabilities.length === 0 ||
                  saveAgentMutation.isPending
                }
                onClick={() => formState && saveAgentMutation.mutate(formState)}
              >
                {saveAgentMutation.isPending
                  ? (zh ? '保存中…' : 'Saving…')
                  : formState?.mode === 'create'
                    ? (zh ? '创建 Agent' : 'Create Agent')
                    : (zh ? '保存修改' : 'Save Changes')}
              </Button>
            </div>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {/* Issue Key Dialog */}
      <Dialog
        open={issueDialogAgent !== null}
        onOpenChange={open => {
          if (!open && issueKeyMutation.isPending) return
          if (!open) setIssueDialogAgent(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{zh ? '签发 Admin Agent API 密钥' : 'Issue Admin Agent Key'}</DialogTitle>
            <DialogDescription>
              {zh
                ? `为「${issueDialogAgent?.name ?? ''}」创建仅存储哈希的 a7s_adm_ 凭据。`
                : `Create a hash-only a7s_adm_ credential for ${issueDialogAgent?.name}.`}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={e => {
              e.preventDefault()
              if (!issueDialogAgent || keyLabel.trim().length < 1 || issueKeyMutation.isPending) return
              const parsedDays = keyExpiryDays.trim() === '' || Number(keyExpiryDays) === 0 ? null : Number(keyExpiryDays)
              issueKeyMutation.mutate({
                agentId: issueDialogAgent.id,
                label: keyLabel.trim(),
                expiresInDays: parsedDays,
              })
            }}
          >
            <div className="space-y-1.5">
              <label htmlFor="key-label-input" className="text-xs font-medium text-foreground">
                {zh ? '密钥备注标签' : 'Key Label'}
              </label>
              <Input
                id="key-label-input"
                value={keyLabel}
                onChange={e => setKeyLabel(e.target.value)}
                placeholder={zh ? '例如：生产环境 CMO 定时任务' : 'e.g. Production CMO Runner'}
                maxLength={80}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="key-expiry-input" className="text-xs font-medium text-foreground">
                {zh ? '有效天数（留空或填 0 表示永不过期）' : 'Expires in Days (blank or 0 for non-expiring)'}
              </label>
              <Input
                id="key-expiry-input"
                type="number"
                min={0}
                max={365}
                value={keyExpiryDays}
                onChange={e => setKeyExpiryDays(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setIssueDialogAgent(null)} disabled={issueKeyMutation.isPending}>
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                disabled={!issueDialogAgent || keyLabel.trim().length < 1 || issueKeyMutation.isPending}
              >
                {issueKeyMutation.isPending ? (zh ? '签发中…' : 'Issuing…') : (zh ? '签发密钥' : 'Issue Key')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* One-time Raw Key Reveal Dialog — blocked from dismissal until copied */}
      <Dialog
        open={issuedSecret !== null}
        disablePointerDismissal={!secretCopied}
        onOpenChange={(open, eventDetails) => {
          if (!open) {
            if (!secretCopied) {
              // Prevent outside-press, Escape, or close-button dismissal before plaintext is copied.
              eventDetails.cancel()
              return
            }
            setIssuedSecret(null)
            setSecretCopied(false)
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{zh ? '请立即复制新密钥（仅展示一次）' : 'Copy Your New Key Now'}</DialogTitle>
            <DialogDescription>
              {zh ? (
                <>服务端仅存储 SHA-256 哈希。关闭此窗口后，<strong>{issuedSecret?.agentName}</strong> 的明文密钥将永远无法再次找回。</>
              ) : (
                <>Only the SHA-256 hash is stored on the server. After closing this dialog, the plaintext key for{' '}
                <strong>{issuedSecret?.agentName}</strong> cannot be retrieved again.</>
              )}
            </DialogDescription>
          </DialogHeader>
          {issuedSecret ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 rounded-xl bg-muted p-3 ring-1 ring-foreground/10">
                <code className="break-all font-mono text-xs text-foreground">{issuedSecret.rawKey}</code>
                <CopyButton
                  value={issuedSecret.rawKey}
                  label={zh ? '复制密钥' : 'Copy Key'}
                  size="sm"
                  onCopied={() => setSecretCopied(true)}
                />
              </div>
              <div className="flex items-start gap-2 rounded-xl bg-warning/10 p-3 text-xs text-warning-ink ring-1 ring-inset ring-warning/25">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>
                  {zh
                    ? '请将密钥存入 0600 权限的本地密钥库或环境变量中。切勿通过命令行参数传递或提交到 Git。复制完成后才能关闭此窗口。'
                    : 'Store this credential in a 0600 local vault or environment variable. Never pass it as a CLI flag or commit it to Git.'}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">
                  {zh ? '未复制前窗口已锁定关闭（防误丢密钥）' : 'Dialog stays locked until you copy the key'}
                </span>
                {secretCopied ? (
                  <Badge variant="success">{zh ? '已复制到剪贴板' : 'Copied to clipboard'}</Badge>
                ) : (
                  <Badge variant="warning">{zh ? '尚未复制' : 'Not copied yet'}</Badge>
                )}
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              disabled={!secretCopied}
              onClick={() => {
                if (!secretCopied) return
                setIssuedSecret(null)
                setSecretCopied(false)
              }}
            >
              {zh ? '我已复制并妥善保存' : 'I Have Saved This Key'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Revoke Key Confirmation */}
      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={open => { if (!open) setRevokeTarget(null) }}
        title={zh ? '撤销 API 密钥' : 'Revoke API Key'}
        description={
          zh
            ? `立即撤销密钥「${revokeTarget?.key.label ?? ''}」（${revokeTarget?.key.keyPrefix ?? ''}…）。使用该密钥的客户端将在下一次请求收到 401 未授权错误。`
            : `Immediately revoke key "${revokeTarget?.key.label ?? ''}" (${revokeTarget?.key.keyPrefix ?? ''}…). Any client using it will receive 401 on the next request.`
        }
        confirmLabel={zh ? '确认撤销密钥' : 'Revoke Key'}
        destructive
        requireReason
        busy={revokeKeyMutation.isPending}
        onConfirm={async ({ reason }) => {
          if (!revokeTarget) return
          await revokeKeyMutation.mutateAsync({
            agentId: revokeTarget.agentId,
            keyId: revokeTarget.key.id,
            reason,
          })
        }}
      />

      {/* Soft Disable / Re-enable Confirmation */}
      <ConfirmDialog
        open={toggleTarget !== null}
        onOpenChange={open => { if (!open) setToggleTarget(null) }}
        title={toggleTarget?.action === 'disable' ? (zh ? '软停用 Admin Agent' : 'Soft-Disable Admin Agent') : (zh ? '重新启用 Admin Agent' : 'Re-enable Admin Agent')}
        description={
          toggleTarget?.action === 'disable'
            ? (zh
              ? `停用「${toggleTarget.agent.name}」将原子吊销其全部活跃 API 密钥并拒绝待审批提案，同时完整保留不可篡改审计记录。`
              : `Disabling "${toggleTarget.agent.name}" atomically revokes all active API keys and rejects pending approvals while retaining its immutable audit history.`)
            : (zh
              ? `重新启用「${toggleTarget?.agent.name ?? ''}」将恢复该服务主体。此前已撤销的密钥保持撤销状态，需要时请重新签发新密钥。`
              : `Re-enabling "${toggleTarget?.agent.name ?? ''}" restores the Agent account. Previously revoked keys remain revoked; issue a fresh key when ready.`)
        }
        confirmLabel={toggleTarget?.action === 'disable' ? (zh ? '确认停用' : 'Disable Agent') : (zh ? '确认重新启用' : 'Re-enable Agent')}
        destructive={toggleTarget?.action === 'disable'}
        requireReason
        busy={toggleAgentMutation.isPending}
        onConfirm={async ({ reason }) => {
          if (!toggleTarget) return
          await toggleAgentMutation.mutateAsync({
            agentId: toggleTarget.agent.id,
            action: toggleTarget.action,
            reason,
          })
        }}
      />

      {confirmDialog}
    </div>
  )
}
