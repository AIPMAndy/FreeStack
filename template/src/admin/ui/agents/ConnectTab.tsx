import { useQuery } from '@tanstack/react-query'
import { Code2, Globe, KeyRound, ShieldCheck, Terminal } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { adminFetch } from '../api'
import { useAdminSession } from '../context'
import { useAdminLocale } from '../i18n'
import { CopyButton } from '../../../components/patterns/CopyButton'
import { Badge } from '../../../components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../../components/ui/tabs'
import { deriveSiteSlug } from './types'

interface OperationsCatalogResponse {
  readonly ok: true
  readonly site: {
    readonly origin: string
    readonly environment: 'test' | 'live' | null
    readonly version: string
  }
  readonly count: number
  readonly operations: ReadonlyArray<{
    readonly id: string
    readonly mcpName: string
    readonly mode: 'read' | 'write'
    readonly risk: string
    readonly capability: string
    readonly summary: string
  }>
}

function CodeBlock({ code, copyLabel }: { readonly code: string; readonly copyLabel: string }) {
  return (
    <div className="relative rounded-xl bg-muted/60 p-3.5 ring-1 ring-foreground/8">
      <div className="absolute top-2.5 right-2.5">
        <CopyButton value={code} label={copyLabel} size="sm" />
      </div>
      <pre className="overflow-x-auto pr-24 font-mono text-[11px] leading-relaxed text-foreground">
        {code}
      </pre>
    </div>
  )
}

export function ConnectTab() {
  const { session } = useAdminSession()
  const { locale } = useAdminLocale()
  const zh = locale === 'zh'
  const [browserLocation, setBrowserLocation] = useState<{ origin: string; hostname: string } | null>(null)

  useEffect(() => {
    setBrowserLocation({ origin: window.location.origin, hostname: window.location.hostname })
  }, [])

  const catalogQuery = useQuery({
    queryKey: ['owner-agent-operations-preview'],
    queryFn: () => adminFetch<OperationsCatalogResponse>('/api/owner/agent/operations'),
    staleTime: 60_000,
  })

  const origin = catalogQuery.data?.site.origin ?? browserLocation?.origin ?? 'https://your-site.example.com'
  const hostname = useMemo(() => {
    if (browserLocation?.hostname) return browserLocation.hostname
    try {
      return new URL(origin).hostname
    } catch {
      return 'your-site.example.com'
    }
  }, [browserLocation?.hostname, origin])
  const siteSlug = useMemo(() => deriveSiteSlug(hostname), [hostname])

  const mcpEndpoint = `${origin}/api/owner/agent/mcp`
  const authHeaderLine = 'Authorization: Bearer $SITE_ADMIN_AGENT_KEY'
  const mcpConfigSnippet = JSON.stringify(
    {
      mcpServers: {
        [`${siteSlug}-admin`]: {
          type: 'http',
          url: mcpEndpoint,
          headers: {
            Authorization: `Bearer ${'$'}{SITE_ADMIN_AGENT_KEY}`,
          },
        },
      },
    },
    null,
    2,
  )

  const claudeCliSnippet = `claude mcp add --transport http ${siteSlug}-admin "${mcpEndpoint}" \\\n  --header "Authorization: Bearer $SITE_ADMIN_AGENT_KEY"`

  const codexTomlSnippet = [
    `# ~/.codex/config.toml`,
    `[mcp_servers.${siteSlug.replaceAll('-', '_')}_admin]`,
    `url = "${mcpEndpoint}"`,
    `bearer_token_env_var = "SITE_ADMIN_AGENT_KEY"`,
  ].join('\n')

  const skillSetupSnippet = [
    `mkdir -p ~/.local/share/freestack-admin-skill/${siteSlug}`,
    `curl -fsSL "${origin}/api/owner/agent/skill?file=SKILL.md" -o ~/.local/share/freestack-admin-skill/${siteSlug}/SKILL.md`,
    `curl -fsSL "${origin}/api/owner/agent/skill?file=admin-client.mjs" -o ~/.local/share/freestack-admin-skill/${siteSlug}/admin-client.mjs`,
    `chmod 700 ~/.local/share/freestack-admin-skill/${siteSlug}`,
    '',
    '# Verify and save key via stdin (stored with 0600 permissions; never pass keys via CLI flags)',
    `printf '%s\\n' "$SITE_ADMIN_AGENT_KEY" | node ~/.local/share/freestack-admin-skill/${siteSlug}/admin-client.mjs add ${siteSlug} ${origin}`,
    '',
    '# Discover permitted operations or start a local stdio MCP bridge',
    `node ~/.local/share/freestack-admin-skill/${siteSlug}/admin-client.mjs ops ${siteSlug}`,
    `node ~/.local/share/freestack-admin-skill/${siteSlug}/admin-client.mjs mcp ${siteSlug}`,
  ].join('\n')

  const rpcSnippet = [
    `curl -fsS -X POST "${origin}/api/owner/agent/execute" \\`,
    '  -H "Authorization: Bearer $SITE_ADMIN_AGENT_KEY" \\',
    '  -H "Content-Type: application/json" \\',
    '  -H "Idempotency-Key: ops-check-0001" \\',
    `  -d '{"operation":"analytics.ops_health.get","input":{}}'`,
  ].join('\n')

  const operationsCount = catalogQuery.data?.operations.length ?? 0

  return (
    <div className="space-y-5">
      {/* Site Identity & Auth Header Banner */}
      <div className="space-y-3 rounded-[var(--radius-card)] bg-card p-4 ring-1 ring-foreground/8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary-ink">
              <ShieldCheck className="size-4" aria-hidden="true" />
            </div>
            <div>
              <div className="text-sm font-semibold text-foreground">{origin}</div>
              <div className="text-xs text-muted-foreground">
                {zh ? (
                  <>仅接受 <code className="font-mono">fs_adm_</code> Bearer 密钥 · 不回退 Cookie 会话 · 独立密钥槽位隔离</>
                ) : (
                  <>Bearer-only <code className="font-mono">fs_adm_</code> keys · Zero cookie fallback · Single-slot DB isolation</>
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="text-[10px]">
              {session.environment === 'live' ? (zh ? '正式环境' : 'LIVE') : session.environment === 'test' ? (zh ? '测试环境' : 'TEST') : 'env'}
            </Badge>
            {operationsCount > 0 ? (
              <Badge variant="outline" className="text-[10px] tabular-nums">
                {zh ? `${operationsCount} 个已注册操作` : `${operationsCount} registered operations`}
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/50 px-3 py-2 ring-1 ring-foreground/6">
          <div className="flex min-w-0 items-center gap-2">
            <KeyRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <code className="break-all font-mono text-xs text-foreground">{authHeaderLine}</code>
          </div>
          <CopyButton value={authHeaderLine} label={zh ? '复制认证请求头' : 'Copy Auth Header'} size="sm" />
        </div>
      </div>

      {/* Card 1: Streamable HTTP MCP with real client tabs */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Globe className="size-4 text-primary-ink" aria-hidden="true" />
              Remote Streamable HTTP MCP (2025-11-25)
            </CardTitle>
            <Badge variant="secondary" className="text-[10px]">
              Codex · Claude Code · Antigravity · MCP Clients
            </Badge>
          </div>
          <CardDescription>
            {zh ? (
              <>直连本站 MCP 端点 <code className="font-mono">{mcpEndpoint}</code>。工具列表会根据该 Agent 已授予的权限实时裁剪，永远不会暴露 <code className="font-mono">human_only</code> 操作。</>
            ) : (
              <>Connect any standard Streamable HTTP MCP client directly to <code className="font-mono">{mcpEndpoint}</code>. Tools are dynamically pruned to the Agent&apos;s granted capabilities and never expose <code className="font-mono">human_only</code> actions.</>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue="claude">
            <TabsList className="mb-3">
              <TabsTrigger value="claude">Claude Code</TabsTrigger>
              <TabsTrigger value="codex">Codex</TabsTrigger>
              <TabsTrigger value="json">{zh ? '通用 MCP JSON' : 'Generic MCP JSON'}</TabsTrigger>
            </TabsList>
            <TabsContent value="claude" className="space-y-3">
              <div>
                <div className="mb-1.5 text-xs font-medium text-muted-foreground">
                  {zh ? '方式 A：终端一键注册（环境变量先 export SITE_ADMIN_AGENT_KEY）' : 'Option A: One-line CLI registration'}
                </div>
                <CodeBlock code={claudeCliSnippet} copyLabel={zh ? '复制命令' : 'Copy command'} />
              </div>
              <div>
                <div className="mb-1.5 text-xs font-medium text-muted-foreground">{zh ? '方式 B：项目 .mcp.json 配置' : 'Option B: Project .mcp.json'}</div>
                <CodeBlock code={mcpConfigSnippet} copyLabel={zh ? '复制 JSON' : 'Copy JSON'} />
              </div>
            </TabsContent>
            <TabsContent value="codex" className="space-y-3">
              <p className="text-xs text-muted-foreground">
                {zh
                  ? '写入 Codex 配置文件（使用 bearer_token_env_var 从环境变量读取密钥，避免明文写入配置文件）：'
                  : 'Add to your Codex config file using bearer_token_env_var so plaintext keys never live in config files:'}
              </p>
              <CodeBlock code={codexTomlSnippet} copyLabel={zh ? '复制 TOML' : 'Copy TOML'} />
            </TabsContent>
            <TabsContent value="json" className="space-y-3">
              <p className="text-xs text-muted-foreground">
                {zh ? '适用于支持 Streamable HTTP headers 配置的标准 MCP 客户端：' : 'Standard mcpServers configuration for any Streamable HTTP MCP client:'}
              </p>
              <CodeBlock code={mcpConfigSnippet} copyLabel={zh ? '复制 JSON' : 'Copy JSON'} />
            </TabsContent>
          </Tabs>
          <p className="mt-3 text-xs text-muted-foreground">
            {zh
              ? '请先在本地 shell 或密钥管理器中 export SITE_ADMIN_AGENT_KEY="fs_adm_..."，切勿把明文密钥硬编码提交到代码仓库。'
              : 'Export SITE_ADMIN_AGENT_KEY in your local shell or secret manager instead of hardcoding plaintext tokens in config files.'}
          </p>
        </CardContent>
      </Card>

      {/* Card 2: Self-Hosted Zero-Dependency CLI & Skill */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Terminal className="size-4 text-primary-ink" aria-hidden="true" />
              {zh ? '零依赖 CLI 与 Skill（自托管直连）' : 'Self-Hosted CLI & Skill (Zero Dependencies)'}
            </CardTitle>
            <Badge variant="outline" className="font-mono text-[10px]">
              slug: {siteSlug}
            </Badge>
          </div>
          <CardDescription>
            {zh
              ? '直接从本站下载 SKILL.md 与 admin-client.mjs。支持多站点 0600 权限凭据库、stdin 密钥核验、强制 HTTPS、拒绝重定向及本地 stdio MCP 桥接。'
              : 'Download SKILL.md and admin-client.mjs directly from this site. Supports multi-site 0600 credential storage, stdin verification, strict HTTPS, redirect rejection, and a local stdio MCP bridge.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <CodeBlock code={skillSetupSnippet} copyLabel={zh ? '复制全部命令' : 'Copy Commands'} />
          <p className="text-xs text-muted-foreground">
            {zh
              ? `每个站点使用由域名生成的独立 slug（当前为 ${siteSlug}），同时管理多个部署站点时不会互相覆盖 Skill 或密钥。`
              : `Each site uses its hostname-derived slug (${siteSlug}) so managing multiple deployments never overwrites another site's skill or credentials.`}
          </p>
        </CardContent>
      </Card>

      {/* Card 3: OpenAPI 3.1 & Typed RPC */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Code2 className="size-4 text-primary-ink" aria-hidden="true" />
            OpenAPI 3.1 &amp; Typed RPC
          </CardTitle>
          <CardDescription>
            {zh
              ? '按调用方权限实时裁剪的机器可读接口目录，配合统一的强类型执行入口。'
              : 'Machine-readable discovery endpoints pruned in real time to the caller\'s capabilities, plus a single typed execution boundary.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {[
              { label: zh ? '操作能力目录' : 'Operations Catalog', path: '/api/owner/agent/operations' },
              { label: 'OpenAPI 3.1.0 Spec', path: '/api/owner/agent/openapi' },
              { label: 'Typed Execute RPC', path: '/api/owner/agent/execute' },
            ].map(ep => (
              <div
                key={ep.path}
                className="flex items-center justify-between gap-2 rounded-xl bg-muted/40 px-3 py-2.5 ring-1 ring-foreground/6"
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium text-foreground">{ep.label}</div>
                  <code className="block truncate font-mono text-[11px] text-muted-foreground">{ep.path}</code>
                </div>
                <CopyButton value={`${origin}${ep.path}`} label={`${zh ? '复制' : 'Copy'} ${ep.label}`} size="icon" />
              </div>
            ))}
          </div>

          <CodeBlock code={rpcSnippet} copyLabel={zh ? '复制 curl 命令' : 'Copy curl'} />
        </CardContent>
      </Card>
    </div>
  )
}
