import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate, useRouterState } from '@tanstack/react-router'
import {
  AlertTriangle,
  BarChart3,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  CreditCard,
  Eye,
  FlaskConical,
  KeyRound,
  LifeBuoy,
  Lock,
  Mail,
  Palette,
  Plus,
  Save,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type ComponentType } from 'react'
import { toast } from 'sonner'
import { CUSTOM_KV_KEY_RE } from '../../admin/settings-registry'
import type { SettingTestResult, SettingsSnapshot } from '../../admin/settings-test'
import { adminFetch, hasAdminCapability } from '../../admin/ui/api'
import { useAdminSession } from '../../admin/ui/context'
import { useAdminLocale } from '../../admin/ui/i18n'
import { DirtyRouteGuard } from '../../admin/ui/dirty-guard'
import {
  localizeSettingGroupDesc,
  localizeSettingGroupLabel,
  localizeTestSpec,
} from '../../admin/ui/settings-zh'
import {
  buildMailPreviewHtml,
  MAIL_PREVIEW_KINDS,
  MAIL_PREVIEW_LOCALES,
  type MailPreviewKind,
  type MailPreviewLocale,
} from '../../admin/ui/mail-preview'
import { DesignPresetGallery } from '../../components/admin/DesignPresetGallery'
import { CopyButton } from '../../components/patterns/CopyButton'
import { SettingField } from '../../components/patterns/SettingField'
import { SettingsTestDialog } from '../../components/patterns/SettingsTestDialog'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card'
import { Input } from '../../components/ui/input'
import { NativeSelect } from '../../components/ui/native-select'
import { Skeleton } from '../../components/ui/skeleton'
import type { AdminTestSpec, SettingFieldSchema } from '../../kernel/contracts'
import { cn } from '../../lib/cn'
import { siteTheme } from '../../studio/site'

export const Route = createFileRoute('/admin/settings')({
  validateSearch: (search: Record<string, unknown>): { group?: string } => ({
    group: typeof search.group === 'string' && search.group ? search.group : undefined,
  }),
  component: AdminSettingsPage,
})

const GROUP_ICONS: Readonly<Record<string, ComponentType<{ className?: string }>>> = {
  general: Settings2,
  appearance: Palette,
  analytics: BarChart3,
  auth: KeyRound,
  payments: CreditCard,
  mail: Mail,
  storage_ai: Cpu,
  support_widget: LifeBuoy,
  ops_notify: Bell,
  custom_kv: Sliders,
}

type GroupConfigTone = 'ready' | 'attention' | 'optional'

const STATUS_DOT_GROUPS = new Set([
  'analytics',
  'auth',
  'payments',
  'mail',
  'storage_ai',
  'support_widget',
  'ops_notify',
])

function resolveGroupConfigTone(
  groupId: string,
  data: SettingsSnapshot,
  val: (key: string) => string,
): GroupConfigTone | null {
  if (!STATUS_DOT_GROUPS.has(groupId)) return null
  const nonEmpty = (key: string) => val(key).trim().length > 0 && data.values[key]?.corrupted !== true

  if (groupId === 'analytics') {
    if (val('A7S_ENABLED') !== 'true') return 'optional'
    return nonEmpty('A7S_SITE_KEY') && nonEmpty('A7S_DOMAIN') ? 'ready' : 'attention'
  }
  if (groupId === 'auth') {
    const bonusNoTurnstile = val('SIGNUP_BONUS_ENABLED') === 'true' && !data.infraStatus.turnstileSecretConfigured
    const partialGoogle =
      (nonEmpty('COMMERCE_GOOGLE_ID') && !nonEmpty('COMMERCE_GOOGLE_SECRET')) ||
      (!nonEmpty('COMMERCE_GOOGLE_ID') && nonEmpty('COMMERCE_GOOGLE_SECRET'))
    if (bonusNoTurnstile || partialGoogle) return 'attention'
    if (
      val('COMMERCE_PASSWORD_AUTH') === 'true' ||
      (nonEmpty('COMMERCE_GOOGLE_ID') && nonEmpty('COMMERCE_GOOGLE_SECRET')) ||
      data.infraStatus.turnstileSecretConfigured
    ) {
      return 'ready'
    }
    return 'optional'
  }
  if (groupId === 'payments') {
    const channels = [
      { on: val('WAFFO_ENABLED') === 'true', ok: nonEmpty('WAFFO_MERCHANT_ID') && nonEmpty('WAFFO_STORE_ID') && nonEmpty('WAFFO_PRIVATE_KEY') },
      { on: val('DODO_ENABLED') === 'true', ok: nonEmpty('DODO_API_KEY') && nonEmpty('DODO_WEBHOOK_SECRET') && nonEmpty('DODO_BUSINESS_ID') },
      { on: val('STRIPE_ENABLED') === 'true', ok: nonEmpty('STRIPE_SECRET_KEY') && nonEmpty('STRIPE_WEBHOOK_SECRET') },
    ]
    const active = channels.filter(c => c.on)
    if (active.length === 0) return 'optional'
    return active.every(c => c.ok) ? 'ready' : 'attention'
  }
  if (groupId === 'mail') {
    const provider = val('COMMERCE_MAIL_PROVIDER') || 'cloudflare'
    const restReady = /^[a-f0-9]{32}$/i.test(val('COMMERCE_CF_EMAIL_ACCOUNT_ID').trim()) && nonEmpty('COMMERCE_CF_EMAIL_API_TOKEN')
    if (provider === 'resend') return nonEmpty('COMMERCE_RESEND_API_KEY') ? 'ready' : 'attention'
    if (provider === 'smtp_relay') return nonEmpty('COMMERCE_SMTP_RELAY_URL') ? 'ready' : 'attention'
    if (provider === 'cloudflare_rest') return restReady ? 'ready' : 'attention'
    if (data.infraStatus.cloudflareMailBinding || restReady) return 'ready'
    return nonEmpty('COMMERCE_EMAIL_FROM') ? 'attention' : 'optional'
  }
  if (groupId === 'storage_ai') {
    const hasAi = nonEmpty('BF16_API_KEY') || nonEmpty('OPENROUTER_API_KEY') || nonEmpty('EVOLINK_API_KEY')
    if (val('MEDIA_LIVE') === 'true' && !hasAi) return 'attention'
    if (data.infraStatus.r2Connected || hasAi) return 'ready'
    return 'optional'
  }
  if (groupId === 'support_widget') {
    const chat = val('SUPPORT_CHAT_PROVIDER')
    if (chat === 'crisp' && !nonEmpty('CRISP_WEBSITE_ID')) return 'attention'
    if (chat === 'tawk' && !nonEmpty('TAWK_PROPERTY_ID')) return 'attention'
    if (val('SUPPORT_TICKETS_ENABLED') === 'true' || chat === 'crisp' || chat === 'tawk') return 'ready'
    return 'optional'
  }
  if (groupId === 'ops_notify') {
    if (val('OPS_NOTIFY_ENABLED') !== 'true') return 'optional'
    const hasChannel =
      nonEmpty('OPS_NOTIFY_TELEGRAM_BOT_TOKEN') ||
      nonEmpty('OPS_NOTIFY_FEISHU_WEBHOOK_URL') ||
      nonEmpty('OPS_NOTIFY_WECOM_WEBHOOK_URL') ||
      nonEmpty('OPS_NOTIFY_DISCORD_WEBHOOK_URL') ||
      nonEmpty('OPS_NOTIFY_WEBHOOK_URL')
    return hasChannel ? 'ready' : 'attention'
  }
  return null
}

interface OwnerGuideContent {
  readonly titleEn: string
  readonly titleZh: string
  readonly bulletsEn: readonly string[]
  readonly bulletsZh: readonly string[]
  readonly links?: readonly { readonly label: string; readonly href: string }[]
}

const OWNER_ECOSYSTEM_GUIDES: Readonly<Record<string, OwnerGuideContent>> = {
  payments: {
    titleEn: 'Owner Gateway Selection Guide',
    titleZh: '站主支付网关选型建议（仅后台可见）',
    bulletsEn: [
      'Waffo Pancake: AIGC-friendly checkout, open to individual founders without a company entity.',
      'Dodo Payments: Suited to overseas companies shipping non-AIGC SaaS; applies stricter review to AIGC categories (prefer Waffo for AIGC).',
      'Stripe: Standard global card & subscription processor when your business entity already operates a Stripe account.',
    ],
    bulletsZh: [
      'Waffo Pancake：对 AIGC 产品友好、个人无需海外公司即可申请。',
      'Dodo Payments：适合拥有海外公司主体的非 AIGC 通用 SaaS；对部分 AIGC 类目审核相对严格（AIGC 产品请优先 Waffo）。',
      '备选 Stripe：已有成熟海外主体与 Stripe 账户时可直接开启，三网关可随时切换并保留老订阅。',
    ],
    links: [
      { label: 'Waffo Pancake ↗', href: 'https://waffo.ai' },
      { label: 'Dodo Payments ↗', href: 'https://dodopayments.com' },
    ],
  },
  storage_ai: {
    titleEn: 'Owner AI & Storage Selection Guide',
    titleZh: '站主 AI 与存储选型建议（仅后台可见）',
    bulletsEn: [
      'BF16.ai (Default text) + EvoLink (Default image/video/TTS): Cost-effective default pairing for fast launches and high-throughput media pipelines.',
      'Zero vendor lock-in: Switch freely to OpenRouter or any OpenAI-compatible HTTPS endpoint at any time.',
      'Cloudflare R2 binds natively inside the Worker with zero third-party OAuth broker.',
    ],
    bulletsZh: [
      '默认推荐 BF16.ai（免审查高性价比文本）+ EvoLink（高性价比多模态生图/视频/语音），开箱即用。',
      '完全尊重自选、零锁定：可随时切换至 OpenRouter 或任意自有 HTTPS 兼容端点。',
      'Cloudflare R2 通过 Worker 原生 Binding 直连，无需第三方中转授权。',
    ],
  },
  analytics: {
    titleEn: 'Why A7s.ai First-Party Analytics',
    titleZh: '为什么内置 A7s.ai 行为分析',
    bulletsEn: [
      'Use A7s.ai to analyze real human & AI visitor behavior so you always know exactly what to improve next.',
      'Separates human traffic, AI crawler reads, and AI-referred visitors, and feeds the 5-step Commerce funnel and automated CMO loop.',
    ],
    bulletsZh: [
      '用 A7s.ai 分析用户行为，知道该改什么。',
      '原生分离人类访客、AI 爬虫抓取与 AI 引荐流量，直连 5 步商业转化漏斗与自动 CMO 改版闭环。',
    ],
  },
}

function matchesShowWhen(
  field: SettingFieldSchema,
  allFields: ReadonlyMap<string, SettingFieldSchema>,
  draftValues: Record<string, string | null>,
  persistedValues: SettingsSnapshot['values'],
): boolean {
  const cond = field.showWhen
  if (!cond) return true
  const depField = allFields.get(cond.key)
  const raw =
    draftValues[cond.key] !== undefined
      ? (draftValues[cond.key] ?? '')
      : (persistedValues[cond.key]?.value ??
          (depField?.defaultValue !== undefined ? String(depField.defaultValue) : ''))
  const normalized = String(raw).trim().toLowerCase()
  if (cond.equals !== undefined) {
    return normalized === String(cond.equals).trim().toLowerCase()
  }
  if (cond.in && cond.in.length > 0) {
    return cond.in.some(candidate => normalized === String(candidate).trim().toLowerCase())
  }
  return true
}

const CF_ACCOUNT_ID_HEX_RE = /^[a-f0-9]{32}$/i

type CloudflareMailTransportMode = 'native_binding' | 'rest_api' | 'rest_api_fallback' | 'not_configured' | 'other'

function resolveCloudflareMailTransport(args: {
  provider: string
  nativeBinding: boolean
  accountId: string
  tokenReady: boolean
}): CloudflareMailTransportMode {
  const normalized = (args.provider || 'cloudflare').trim().toLowerCase()
  const restReady = CF_ACCOUNT_ID_HEX_RE.test(args.accountId.trim()) && args.tokenReady
  if (normalized === 'cloudflare_rest') {
    return restReady ? 'rest_api' : 'not_configured'
  }
  if (normalized === 'cloudflare') {
    if (args.nativeBinding) return 'native_binding'
    if (restReady) return 'rest_api_fallback'
    return 'not_configured'
  }
  return 'other'
}

interface EmailNormalizePreviewResponse {
  readonly valid: boolean
  readonly error?: string
  readonly deliveryEmail: string | null
  readonly canonicalEmail: string | null
  readonly domain: string | null
  readonly canonicalDomain: string | null
  readonly isDisposable: boolean
  readonly blockedForBonus: boolean
  readonly bonusReason: string | null
  readonly foldedGoogle: boolean
  readonly strippedPlusTag: boolean
  readonly aliasNormalizationEnabled: boolean
  readonly signupBonusEnabled: boolean
}

function AdminSettingsPage() {
  const queryClient = useQueryClient()
  const { session, refreshSession } = useAdminSession()
  const { locale, t } = useAdminLocale()
  const navigate = useNavigate()
  const zh = locale === 'zh'
  const canWrite = hasAdminCapability(session, 'admin.settings.write')
  const canTest = hasAdminCapability(session, 'admin.settings.test')
  const isOwnerPrincipal =
    session.principal.isEnvOwner ||
    session.principal.kind === 'human_owner' ||
    session.principal.roles.includes('super_admin') ||
    session.principal.capabilities.includes('*')

  const searchStr = useRouterState({ select: state => state.location.searchStr })
  const urlGroup = new URLSearchParams(searchStr).get('group')?.trim() || ''
  const activeGroup = urlGroup || 'general'

  function selectGroup(groupId: string) {
    void navigate({
      to: '/admin/settings',
      search: prev => ({ ...prev, group: groupId }),
      replace: true,
      resetScroll: false,
    })
  }
  const [draftValues, setDraftValues] = useState<Record<string, string | null>>({})
  const [draftCustomKv, setDraftCustomKv] = useState<Record<string, string | null>>({})
  const [newKvKey, setNewKvKey] = useState('')
  const [newKvVal, setNewKvVal] = useState('')
  const [activeTestSpec, setActiveTestSpec] = useState<AdminTestSpec | null>(null)
  const [themeSaving, setThemeSaving] = useState(false)
  const [collapsedGuides, setCollapsedGuides] = useState<Record<string, boolean>>({})

  // 8-language mail sandbox preview state
  const [mailPreviewKind, setMailPreviewKind] = useState<MailPreviewKind>('login')
  const [mailPreviewLocale, setMailPreviewLocale] = useState<MailPreviewLocale>(locale === 'zh' ? 'zh' : 'en')

  // Interactive email normalization live tester (auth group)
  const [normTestEmail, setNormTestEmail] = useState('A.lice+promo@googlemail.com')
  const [normTestResult, setNormTestResult] = useState<EmailNormalizePreviewResponse | null>(null)
  const [normTestLoading, setNormTestLoading] = useState(false)
  const [normTestError, setNormTestError] = useState<string | null>(null)

  const settingsQuery = useQuery({
    queryKey: ['admin-settings', session.principal.actorId],
    queryFn: () => adminFetch<SettingsSnapshot>('/api/admin/settings'),
  })

  const saveMutation = useMutation({
    mutationFn: (payload: { values?: Record<string, string | null>; customKv?: Record<string, string | null> }) =>
      adminFetch('/api/admin/settings', { method: 'PUT', body: payload }),
    onSuccess: async () => {
      toast.success(locale === 'zh' ? '配置已保存' : 'Settings saved')
      setDraftValues({})
      setDraftCustomKv({})
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-settings'] }),
        refreshSession(),
      ])
    },
    onError: err => toast.error(err.message),
  })

  const data = settingsQuery.data
  const groups = data?.groups ?? []
  const currentGroup = groups.find(g => g.id === activeGroup) ?? groups[0]
  const groupTests = (data?.testSpecs ?? []).filter(tSpec => tSpec.groupId === currentGroup?.id)
  const dirtyCount = Object.keys(draftValues).length + Object.keys(draftCustomKv).length

  const allFieldsMap = useMemo(() => {
    const map = new Map<string, SettingFieldSchema>()
    for (const grp of groups) {
      for (const f of grp.fields) map.set(f.key, f)
    }
    return map
  }, [groups])

  // Compute which secret keys are currently required due to unsaved endpoint URL edits
  const requiredSecretMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const [key] of Object.entries(draftValues)) {
      const field = allFieldsMap.get(key)
      if (!field?.endpointSecretKeys?.length) continue
      for (const secretKey of field.endpointSecretKeys) {
        map.set(secretKey, key)
      }
    }
    return map
  }, [allFieldsMap, draftValues])

  const dirtyCountByGroup = useMemo(() => {
    const counts = new Map<string, number>()
    for (const grp of groups) {
      let c = 0
      for (const f of grp.fields) {
        if (Object.hasOwn(draftValues, f.key)) c += 1
      }
      if (grp.id === 'custom_kv') c += Object.keys(draftCustomKv).length
      if (c > 0) counts.set(grp.id, c)
    }
    return counts
  }, [draftCustomKv, draftValues, groups])

  const effectiveValue = useCallback(
    (key: string): string => {
      if (Object.hasOwn(draftValues, key)) return draftValues[key] ?? ''
      return data?.values[key]?.value ?? ''
    },
    [data, draftValues],
  )

  const testPreviewContext = useMemo(() => {
    if (!activeTestSpec || !data) return []
    const items: Array<{ label: string; value: string }> = []
    if (activeTestSpec.id === 'test.a7s') {
      items.push({ label: zh ? '域名' : 'Domain', value: effectiveValue('A7S_DOMAIN') || (zh ? '未设置' : '(unset)') })
      items.push({ label: zh ? '站点 ID' : 'Site ID', value: effectiveValue('A7S_SITE_ID') || (zh ? '未设置' : '(unset)') })
    } else if (activeTestSpec.id === 'test.mail') {
      const mailProvider = effectiveValue('COMMERCE_MAIL_PROVIDER') || 'cloudflare'
      const cfMode = resolveCloudflareMailTransport({
        provider: mailProvider,
        nativeBinding: data.infraStatus.cloudflareMailBinding,
        accountId: effectiveValue('COMMERCE_CF_EMAIL_ACCOUNT_ID'),
        tokenReady:
          Boolean(effectiveValue('COMMERCE_CF_EMAIL_API_TOKEN').trim()) &&
          data.values.COMMERCE_CF_EMAIL_API_TOKEN?.corrupted !== true,
      })
      items.push({ label: zh ? '发信通道' : 'Provider', value: mailProvider })
      if (cfMode !== 'other') {
        const modeLabel =
          cfMode === 'native_binding'
            ? (zh ? '原生 Binding' : 'Native Binding')
            : cfMode === 'rest_api'
              ? 'REST API'
              : cfMode === 'rest_api_fallback'
                ? (zh ? 'REST API（自动回退）' : 'REST API (Auto Fallback)')
                : (zh ? '未配置' : 'Not Configured')
        items.push({ label: zh ? 'Cloudflare 传输模式' : 'CF Transport', value: modeLabel })
      }
      items.push({ label: zh ? '发件人' : 'From', value: effectiveValue('COMMERCE_EMAIL_FROM') || (zh ? '未设置' : '(unset)') })
    } else if (activeTestSpec.id === 'test.storage_ai') {
      items.push({ label: zh ? '文本模型供应商' : 'Text LLM', value: effectiveValue('MEDIA_TEXT_PROVIDER') || 'bf16' })
      items.push({ label: 'R2 Binding', value: data.infraStatus.r2Connected ? (zh ? '已绑定' : 'Connected') : (zh ? '未绑定' : 'Unbound') })
    } else if (activeTestSpec.id === 'test.widget') {
      items.push({ label: zh ? '浮窗供应商' : 'Provider', value: effectiveValue('SUPPORT_CHAT_PROVIDER') || 'none' })
    } else if (activeTestSpec.id === 'test.google_oidc') {
      items.push({ label: 'Client ID', value: effectiveValue('COMMERCE_GOOGLE_ID') || (zh ? '未设置' : '(unset)') })
    }
    return items
  }, [activeTestSpec, data, effectiveValue, zh])

  const brandPreviewKey = `${draftValues.BRAND_NAME ?? ''}|${draftValues.BRAND_LOGO_URL ?? ''}|${draftValues.SUPPORT_EMAIL ?? ''}`
  const serverMailPreviewQuery = useQuery({
    queryKey: ['admin-mail-preview', mailPreviewKind, mailPreviewLocale, brandPreviewKey, effectiveValue('BRAND_NAME'), effectiveValue('BRAND_LOGO_URL'), effectiveValue('SUPPORT_EMAIL')],
    enabled: currentGroup?.id === 'mail' || activeTestSpec?.id === 'test.mail',
    queryFn: () =>
      adminFetch<{ subject: string; html: string; engine: string }>('/api/admin/settings/mail-preview', {
        method: 'POST',
        body: {
          kind: mailPreviewKind,
          language: mailPreviewLocale,
          brandName: effectiveValue('BRAND_NAME') || effectiveValue('SITE_TITLE') || undefined,
          brandLogoUrl: effectiveValue('BRAND_LOGO_URL') || undefined,
          supportEmail: effectiveValue('SUPPORT_EMAIL') || undefined,
        },
      }),
  })

  const localMailPreview = useMemo(() => {
    if (currentGroup?.id !== 'mail' || !data) return null
    return buildMailPreviewHtml({
      kind: mailPreviewKind,
      locale: mailPreviewLocale,
      brandName: effectiveValue('BRAND_NAME') || effectiveValue('SITE_TITLE') || session.site?.brandName,
      brandLogoUrl: effectiveValue('BRAND_LOGO_URL') || session.site?.brandLogoUrl,
      supportEmail: effectiveValue('SUPPORT_EMAIL'),
      origin: typeof window !== 'undefined' ? window.location.origin : 'https://app.example.com',
    })
  }, [
    currentGroup?.id,
    data,
    effectiveValue,
    mailPreviewKind,
    mailPreviewLocale,
    session.site?.brandLogoUrl,
    session.site?.brandName,
  ])

  const mailPreview = serverMailPreviewQuery.data ?? localMailPreview

  const draftBlockedDomains = effectiveValue('AUTH_BLOCKED_EMAIL_DOMAINS')
  useEffect(() => {
    if (currentGroup?.id !== 'auth' || !data) return
    const trimmed = normTestEmail.trim()
    if (!trimmed) {
      setNormTestResult(null)
      setNormTestError(null)
      setNormTestLoading(false)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      setNormTestLoading(true)
      setNormTestError(null)
      adminFetch<EmailNormalizePreviewResponse>('/api/admin/settings/email-normalize-preview', {
        method: 'POST',
        body: {
          email: trimmed,
          ...(draftBlockedDomains.trim() ? { blockedDomains: draftBlockedDomains.trim() } : {}),
        },
      })
        .then(res => {
          if (!cancelled) setNormTestResult(res)
        })
        .catch(err => {
          if (!cancelled) {
            setNormTestResult(null)
            setNormTestError(err instanceof Error ? err.message : (zh ? '预览失败' : 'Preview failed'))
          }
        })
        .finally(() => {
          if (!cancelled) setNormTestLoading(false)
        })
    }, 240)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [currentGroup?.id, data, normTestEmail, draftBlockedDomains, zh])

  function updateDraft(key: string, value: string | null) {
    setDraftValues(prev => ({ ...prev, [key]: value }))
  }

  async function handleThemePresetChange(next: { preset: string; mode: string }) {
    if (!canWrite || !data?.canPersist) return
    setThemeSaving(true)
    try {
      await adminFetch('/api/admin/settings', {
        method: 'PUT',
        body: { values: { THEME_PRESET: next.preset, THEME_MODE: next.mode } },
      })
      setDraftValues(prev => {
        if (!Object.hasOwn(prev, 'THEME_PRESET') && !Object.hasOwn(prev, 'THEME_MODE')) return prev
        const { THEME_PRESET: _p, THEME_MODE: _m, ...rest } = prev
        return rest
      })
      toast.success(
        locale === 'zh'
          ? `主题已切换为 ${next.preset}（${next.mode}）`
          : `Theme updated to ${next.preset} (${next.mode})`,
      )
      await queryClient.invalidateQueries({ queryKey: ['admin-settings'] })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : (zh ? '主题保存失败，已恢复原主题' : 'Failed to save theme'))
      throw error
    } finally {
      setThemeSaving(false)
    }
  }

  function addCustomKvEntry() {
    const cleanKey = newKvKey.trim().startsWith('custom.') ? newKvKey.trim() : `custom.${newKvKey.trim()}`
    if (!CUSTOM_KV_KEY_RE.test(cleanKey)) {
      toast.error(zh ? '键名必须匹配 custom.<小写键名>（前缀后 2–63 位小写字母、数字或下划线）' : 'Key must match custom.<lowercase_key> (2–63 chars after prefix)')
      return
    }
    setDraftCustomKv(prev => ({ ...prev, [cleanKey]: newKvVal }))
    setNewKvKey('')
    setNewKvVal('')
  }

  if (settingsQuery.isLoading || !data) {
    return <Skeleton className="h-96 rounded-[var(--radius-card)]" />
  }

  const mergedCustomKv: Record<string, string> = { ...data.customKv }
  for (const [k, v] of Object.entries(draftCustomKv)) {
    if (v === null) delete mergedCustomKv[k]
    else mergedCustomKv[k] = v
  }

  const activeGuide = currentGroup ? OWNER_ECOSYSTEM_GUIDES[currentGroup.id] : undefined
  const settingValue = (key: string) =>
    draftValues[key] !== undefined ? String(draftValues[key] ?? '') : (data.values[key]?.value ?? '')
  const defaultGuideCollapsed =
    currentGroup?.id === 'storage_ai'
      ? (settingValue('MEDIA_TEXT_PROVIDER') || 'bf16') !== 'bf16'
      : currentGroup?.id === 'payments'
        ? settingValue('WAFFO_ENABLED') !== 'true' &&
          (settingValue('DODO_ENABLED') === 'true' || settingValue('STRIPE_ENABLED') === 'true')
        : false
  const ownerOnlyKeySet = new Set(data.ownerOnlyKeys ?? [])
  const paymentEnv = session.environment ?? (settingValue('COMMERCE_MODE') === 'live' ? 'live' : 'test')

  const envSourcedCount = Object.values(data.values).filter(e => e.source === 'env').length

  const isGuideCollapsed = currentGroup
    ? (collapsedGuides[currentGroup.id] ?? defaultGuideCollapsed)
    : false

  return (
    <div className="space-y-6 pb-20">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">{t('settings.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('settings.subtitle')}</p>
      </div>

      {!data.canPersist ? (
        <div className="rounded-[var(--radius-card)] bg-muted/60 px-4 py-3 text-xs text-muted-foreground ring-1 ring-foreground/8">
          {t('settings.readOnlyBanner')}
        </div>
      ) : null}

      {data.corruptedKeys.length > 0 ? (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-[var(--radius-card)] bg-destructive/10 px-4 py-3 text-xs text-foreground ring-1 ring-destructive/30 sm:flex-row sm:items-start sm:justify-between"
        >
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 font-semibold text-destructive-ink">
              <AlertTriangle className="size-4" aria-hidden="true" />
              {zh ? '检测到密文无法解密的密钥项' : 'Encrypted settings that cannot be decrypted'}
            </div>
            <p className="text-muted-foreground">
              {zh
                ? '这些密钥无法使用当前 RUNTIME_CONFIG_MASTER_KEY 解密（主密钥可能已轮换）。请重新输入明文并保存以恢复。'
                : 'These entries cannot be decrypted with the current RUNTIME_CONFIG_MASTER_KEY. Re-enter and save their values to recover.'}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {data.corruptedKeys.map(k => (
                <Badge key={k} variant="destructive" className="font-mono text-[10px]">
                  {k}
                </Badge>
              ))}
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0 self-start"
            onClick={() => {
              const targetKey = data.corruptedKeys[0]
              if (!targetKey) return
              const targetGroup = groups.find(g => g.fields.some(f => f.key === targetKey))
              if (targetGroup) selectGroup(targetGroup.id)
              window.setTimeout(() => {
                document.getElementById(`setting-field-${targetKey}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                document.getElementById(`setting-field-${targetKey}`)?.focus()
              }, 80)
            }}
          >
            {zh ? '前往修复' : 'Fix now'}
          </Button>
        </div>
      ) : null}

      {envSourcedCount > 0 ? (
        <div className="rounded-[var(--radius-card)] bg-info/10 px-4 py-2.5 text-xs text-muted-foreground ring-1 ring-info/25">
          {zh
            ? `提示：当前有 ${envSourcedCount} 项配置来自 平台环境变量或 Secret 绑定（标记为「环境变量」）。非保护型配置在后台保存到 D1 后将优先生效；受保护密钥与运行时基础设施绑定仅能通过环境变量调整。`
            : `Notice: ${envSourcedCount} setting(s) currently come from platform env/secrets. Non-protected settings saved here to D1 take precedence; protected secrets and runtime bindings stay env-managed.`}
        </div>
      ) : null}

      {/* macOS System Settings style 2-column layout (mobile horizontal strip + desktop sticky left rail) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[220px_minmax(0,1fr)] lg:items-start">
        <nav
          aria-label={zh ? '配置分组' : 'Settings groups'}
          className="flex gap-1.5 overflow-x-auto pb-1 lg:sticky lg:top-[calc(5rem+var(--top-banner-h,0px))] lg:flex-col lg:overflow-visible lg:pb-0"
        >
          {groups.map(group => {
            const active = currentGroup?.id === group.id
            const Icon = GROUP_ICONS[group.id] ?? Settings2
            const groupDirty = dirtyCountByGroup.get(group.id) ?? 0
            const label = localizeSettingGroupLabel(group.id, group.label, locale)
            const tone = resolveGroupConfigTone(group.id, data, effectiveValue)
            const toneLabel =
              tone === 'ready'
                ? (zh ? '已配置' : 'Configured')
                : tone === 'attention'
                  ? (zh ? '待补全' : 'Needs attention')
                  : (zh ? '可选/未配置' : 'Optional / unconfigured')
            return (
              <button
                key={group.id}
                type="button"
                onClick={() => selectGroup(group.id)}
                className={cn(
                  'flex shrink-0 items-center justify-between gap-2 rounded-[var(--radius-button)] px-3 py-2 text-left text-xs font-medium transition-colors lg:w-full',
                  active
                    ? 'bg-sidebar-accent text-sidebar-accent-foreground shadow-2xs ring-1 ring-inset ring-foreground/10'
                    : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground',
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{label}</span>
                </span>
                {groupDirty > 0 ? (
                  <Badge variant="warning" className="h-4 min-w-4 justify-center px-1 text-[11px] leading-none">
                    {groupDirty}
                  </Badge>
                ) : tone ? (
                  <span
                    title={toneLabel}
                    className="inline-flex shrink-0 items-center"
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'size-1.5 rounded-full',
                        tone === 'ready'
                          ? 'bg-success'
                          : tone === 'attention'
                            ? 'bg-warning'
                            : 'bg-muted-foreground/35',
                      )}
                    />
                    <span className="sr-only">{toneLabel}</span>
                  </span>
                ) : null}
              </button>
            )
          })}
        </nav>

        {currentGroup ? (
          <div className="min-w-0 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-foreground">
                  {localizeSettingGroupLabel(currentGroup.id, currentGroup.label, locale)}
                </h2>
                {localizeSettingGroupDesc(currentGroup.id, currentGroup.description, locale) ? (
                  <p className="text-xs text-muted-foreground">{localizeSettingGroupDesc(currentGroup.id, currentGroup.description, locale)}</p>
                ) : null}
              </div>
              {canTest && groupTests.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {groupTests.map(spec => (
                    <Button
                      key={spec.id}
                      type="button"
                      variant="outline"
                      size="sm"
                      className="gap-1.5 text-xs"
                      onClick={() => setActiveTestSpec(spec)}
                    >
                      <FlaskConical className="size-3.5" aria-hidden="true" />
                      {localizeTestSpec(spec, locale).title}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>

            {/* Restrained Owner-Only Ecosystem Guide Card (Payments / Storage & AI / Analytics) */}
            {activeGuide ? (
              <div className="rounded-[var(--radius-card)] bg-muted/35 px-4 py-3 ring-1 ring-foreground/8">
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedGuides(prev => ({ ...prev, [currentGroup.id]: !isGuideCollapsed }))
                  }
                  className="flex w-full items-center justify-between gap-2 text-left"
                >
                  <span className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <Sparkles className="size-3.5 text-info-ink" aria-hidden="true" />
                    {locale === 'zh' ? activeGuide.titleZh : activeGuide.titleEn}
                  </span>
                  {isGuideCollapsed ? (
                    <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  ) : (
                    <ChevronUp className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  )}
                </button>
                {!isGuideCollapsed ? (
                  <div className="mt-2 space-y-2">
                    <ul className="space-y-1 pl-5 text-xs leading-relaxed text-muted-foreground list-disc">
                      {(locale === 'zh' ? activeGuide.bulletsZh : activeGuide.bulletsEn).map(line => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                    {activeGuide.links && activeGuide.links.length > 0 && (
                      <div className="flex flex-wrap items-center gap-3 pl-5 pt-1 text-xs font-medium">
                        {activeGuide.links.map(item => (
                          <a
                            key={item.href}
                            href={item.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-primary-ink underline-offset-4 hover:underline"
                          >
                            {item.label}
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Dedicated Instant-Preview 0-Purple DESIGN.md Gallery in Appearance Group */}
            {currentGroup.id === 'appearance' ? (
              <DesignPresetGallery
                value={draftValues.THEME_PRESET ?? data.values.THEME_PRESET?.value ?? undefined}
                mode={draftValues.THEME_MODE ?? data.values.THEME_MODE?.value ?? undefined}
                compiledDesignSlug={siteTheme.designSlug}
                canPersist={data.canPersist && canWrite}
                saving={themeSaving}
                locale={locale}
                onChange={handleThemePresetChange}
              />
            ) : null}

            {/* Active Cloudflare Email transport mode indicator */}
            {currentGroup.id === 'mail' ? (() => {
              const mailProvider = effectiveValue('COMMERCE_MAIL_PROVIDER') || 'cloudflare'
              const tokenReady =
                Boolean(effectiveValue('COMMERCE_CF_EMAIL_API_TOKEN').trim()) &&
                data.values.COMMERCE_CF_EMAIL_API_TOKEN?.corrupted !== true
              const cfMode = resolveCloudflareMailTransport({
                provider: mailProvider,
                nativeBinding: data.infraStatus.cloudflareMailBinding,
                accountId: effectiveValue('COMMERCE_CF_EMAIL_ACCOUNT_ID'),
                tokenReady,
              })
              if (cfMode === 'other') return null
              const modeBadgeVariant =
                cfMode === 'native_binding'
                  ? 'success'
                  : cfMode === 'rest_api' || cfMode === 'rest_api_fallback'
                    ? 'info'
                    : 'warning'
              const modeLabel =
                cfMode === 'native_binding'
                  ? (zh ? 'Native Binding（原生绑定）' : 'Native Binding')
                  : cfMode === 'rest_api'
                    ? 'REST API'
                    : cfMode === 'rest_api_fallback'
                      ? (zh ? 'REST API（自动回退）' : 'REST API (Auto Fallback)')
                      : (zh ? 'Not Configured（未配置）' : 'Not Configured')
              const modeDesc =
                cfMode === 'native_binding'
                  ? (zh
                      ? '当前通过 Worker 原生 COMMERCE_EMAIL 绑定直连发信；如后续移除绑定且填好 REST 凭证，将自动无缝回退至 REST API。'
                      : 'Dispatching directly through the attached Worker COMMERCE_EMAIL native binding; REST credentials act as automatic fallback.')
                  : cfMode === 'rest_api'
                    ? (zh
                        ? '当前通过官方 Cloudflare Email Sending REST API 发信（请使用仅授予 Account Email Sending: Edit 权限的最小权限令牌）。'
                        : 'Dispatching via the official Cloudflare Email Sending REST API. Use a least-privilege token scoped only to Email Sending: Edit.')
                    : cfMode === 'rest_api_fallback'
                      ? (zh
                          ? '未检测到原生 COMMERCE_EMAIL 绑定，已自动切换至 Cloudflare Email REST API 模式发送邮件。'
                          : 'No native COMMERCE_EMAIL binding is attached; automatically falling back to the Cloudflare Email REST API.')
                      : (zh
                          ? '当前未检测到原生 COMMERCE_EMAIL 绑定，且尚未填齐 32 位 Account ID 与最小权限 API Token。'
                          : 'Neither a native COMMERCE_EMAIL binding nor complete REST credentials (32-hex Account ID + API token) are configured.')
              return (
                <div className="flex flex-col gap-2 rounded-[var(--radius-card)] bg-muted/35 px-4 py-3 text-xs ring-1 ring-foreground/8 sm:flex-row sm:items-center sm:justify-between">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                      <span>{zh ? '当前 Cloudflare 邮件传输模式' : 'Active Cloudflare Email Transport'}</span>
                      <Badge variant={modeBadgeVariant}>{modeLabel}</Badge>
                    </div>
                    <p className="text-[11px] leading-relaxed text-muted-foreground">{modeDesc}</p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <Badge variant={data.infraStatus.cloudflareMailBinding ? 'success' : 'secondary'} className="text-[10px]">
                      {zh ? '原生绑定' : 'Binding'}: {data.infraStatus.cloudflareMailBinding ? (zh ? '已挂载' : 'Attached') : (zh ? '未挂载' : 'Unbound')}
                    </Badge>
                    <Badge variant={CF_ACCOUNT_ID_HEX_RE.test(effectiveValue('COMMERCE_CF_EMAIL_ACCOUNT_ID').trim()) && tokenReady ? 'info' : 'secondary'} className="text-[10px]">
                      REST: {CF_ACCOUNT_ID_HEX_RE.test(effectiveValue('COMMERCE_CF_EMAIL_ACCOUNT_ID').trim()) && tokenReady ? (zh ? '就绪' : 'Ready') : (zh ? '未就绪' : 'Incomplete')}
                    </Badge>
                  </div>
                </div>
              )
            })() : null}

            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              {currentGroup.fields
                .filter(field => {
                  if (currentGroup.id === 'appearance' && (field.key === 'THEME_PRESET' || field.key === 'THEME_MODE')) {
                    return false
                  }
                  return matchesShowWhen(field, allFieldsMap, draftValues, data.values)
                })
                .map(field => (
                  <SettingField
                    key={field.key}
                    field={field}
                    entry={data.values[field.key]}
                    draftValue={draftValues[field.key]}
                    canPersist={data.canPersist && canWrite}
                    hasMasterSecret={data.hasMasterSecret}
                    ownerOnlyLocked={!isOwnerPrincipal && ownerOnlyKeySet.has(field.key)}
                    requiredByEndpointKey={requiredSecretMap.get(field.key) ?? null}
                    locale={locale}
                    onChange={updateDraft}
                  />
                ))}
            </div>

            {/* Risk Guardrail Health Card & Live Email Normalization Tester under Auth Group */}
            {currentGroup.id === 'auth' ? (() => {
              const bonusEnabled = effectiveValue('SIGNUP_BONUS_ENABLED').toLowerCase() === 'true'
              const aliasNormEnabled = effectiveValue('EMAIL_ALIAS_NORMALIZATION_ENABLED').toLowerCase() !== 'false'
              const rawCredits = Number.parseInt(effectiveValue('SIGNUP_BONUS_CREDITS') || '20', 10)
              const rawDailyCap = Number.parseInt(effectiveValue('SIGNUP_BONUS_DAILY_CAP') || '200', 10)
              const bonusCredits = Number.isFinite(rawCredits) && rawCredits >= 0 ? rawCredits : 20
              const bonusDailyCap = Number.isFinite(rawDailyCap) && rawDailyCap >= 0 ? rawDailyCap : 200
              const maxDailyExposure = bonusCredits * bonusDailyCap
              const missingTurnstileWarning = bonusEnabled && !data.infraStatus.turnstileSecretConfigured
              return (
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle className="flex items-center gap-2 text-sm">
                        {missingTurnstileWarning ? (
                          <ShieldAlert className="size-4 text-warning-ink" aria-hidden="true" />
                        ) : (
                          <ShieldCheck className="size-4 text-success-ink" aria-hidden="true" />
                        )}
                        {zh ? '风控护栏健康卡与邮箱归一化试测' : 'Risk Guardrail Health & Email Normalization Tester'}
                      </CardTitle>
                      {!canWrite ? (
                        <Badge variant="outline" className="gap-1 text-[10px]">
                          <Lock className="size-3" aria-hidden="true" />
                          {zh ? '只读权限' : 'Read-Only'}
                        </Badge>
                      ) : null}
                    </div>
                    <CardDescription className="text-xs leading-relaxed">
                      {zh
                        ? '随未保存草稿实时测算新人礼遇单日最大积分敞口，并预览白名单邮箱归一化与一次性域名拦截判定（零副作用、不发邮件）。'
                        : 'Live preview of welcome bonus exposure and whitelist email canonicalization + disposable-domain bonus checks without sending mail.'}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {missingTurnstileWarning ? (
                      <div
                        role="alert"
                        className="flex items-start gap-2.5 rounded-[var(--radius-card)] bg-warning/14 px-3.5 py-2.5 text-xs text-foreground ring-1 ring-warning/35"
                      >
                        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning-ink" aria-hidden="true" />
                        <div className="space-y-0.5">
                          <div className="font-semibold text-warning-ink">
                            {zh ? '已开启新人礼遇，但尚未配置 Cloudflare Turnstile' : 'Signup bonus is enabled without Cloudflare Turnstile'}
                          </div>
                          <p className="text-[11px] leading-relaxed text-muted-foreground">
                            {zh
                              ? '强烈建议先在环境变量中绑定 TURNSTILE_SECRET_KEY 与 TURNSTILE_HOSTNAMES 并填写 TURNSTILE_SITE_KEY，以防止自动化批量注册套取体验积分。'
                              : 'Configure TURNSTILE_SECRET_KEY, TURNSTILE_HOSTNAMES, and TURNSTILE_SITE_KEY before enabling public welcome bonuses to deter automated abuse.'}
                          </p>
                        </div>
                      </div>
                    ) : null}

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="rounded-[var(--radius-card)] bg-muted/35 p-3 ring-1 ring-foreground/8">
                        <div className="text-[11px] text-muted-foreground">
                          {zh ? '单日最大礼遇敞口（UTC）' : 'Max Daily Bonus Exposure (UTC)'}
                        </div>
                        <div className="mt-1 font-display text-xl font-semibold text-foreground tabular-nums">
                          {bonusEnabled
                            ? bonusDailyCap === 0
                              ? (zh ? '无上限' : 'Uncapped')
                              : maxDailyExposure.toLocaleString()
                            : '0'}
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
                          {bonusEnabled
                            ? bonusDailyCap === 0
                              ? (zh ? '建议设置正整数每日熔断阀' : 'Set a positive daily cap for safety')
                              : `${bonusCredits.toLocaleString()} × ${bonusDailyCap.toLocaleString()} ${zh ? '积分/天' : 'credits/day'}`
                            : (zh ? '新人礼遇当前已关闭' : 'Welcome bonus currently disabled')}
                        </div>
                      </div>

                      <div className="rounded-[var(--radius-card)] bg-muted/35 p-3 ring-1 ring-foreground/8">
                        <div className="text-[11px] text-muted-foreground">
                          {zh ? 'Turnstile 人机校验' : 'Cloudflare Turnstile'}
                        </div>
                        <div className="mt-1.5">
                          <Badge variant={data.infraStatus.turnstileSecretConfigured ? 'success' : bonusEnabled ? 'warning' : 'secondary'}>
                            {data.infraStatus.turnstileSecretConfigured
                              ? (zh ? '已配置' : 'Configured')
                              : (zh ? '未配置' : 'Not Configured')}
                          </Badge>
                        </div>
                        <div className="mt-1 text-[11px] text-muted-foreground">
                          {zh ? '守护登录、注册与魔法链接' : 'Protects sign-up, login & magic links'}
                        </div>
                      </div>

                      <div className="rounded-[var(--radius-card)] bg-muted/35 p-3 ring-1 ring-foreground/8">
                        <div className="text-[11px] text-muted-foreground">
                          {zh ? '邮箱别名归一化防刷' : 'Alias Normalization'}
                        </div>
                        <div className="mt-1.5">
                          <Badge variant={aliasNormEnabled ? 'success' : 'warning'}>
                            {aliasNormEnabled ? (zh ? '已启用' : 'Enabled') : (zh ? '已关闭' : 'Disabled')}
                          </Badge>
                        </div>
                        <div className="mt-1 text-[11px] text-muted-foreground">
                          {zh ? '同规范指纹终生仅发 1 次体验分' : 'One welcome claim per canonical fingerprint'}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-2 rounded-[var(--radius-card)] bg-muted/25 p-3.5 ring-1 ring-foreground/8">
                      <label htmlFor="email-normalize-tester" className="block text-xs font-medium text-foreground">
                        {zh ? '邮箱归一化实时测试条' : 'Email Normalization Live Tester'}
                      </label>
                      <Input
                        id="email-normalize-tester"
                        type="text"
                        value={normTestEmail}
                        onChange={e => setNormTestEmail(e.target.value)}
                        placeholder="A.lice+promo@googlemail.com"
                        className="font-mono text-xs"
                      />
                      {normTestLoading ? (
                        <p className="text-[11px] text-muted-foreground">{zh ? '正在计算归一化结果…' : 'Calculating preview…'}</p>
                      ) : normTestError ? (
                        <p className="text-[11px] text-destructive-ink">{normTestError}</p>
                      ) : normTestResult ? (
                        normTestResult.valid ? (
                          <div className="space-y-1.5 pt-1 text-xs">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                              <span className="text-muted-foreground">
                                {zh ? '投递地址' : 'Delivery'}: <code className="font-mono text-foreground">{normTestResult.deliveryEmail}</code>
                              </span>
                              <span className="text-muted-foreground">→</span>
                              <span className="text-muted-foreground">
                                {zh ? '规范指纹地址' : 'Canonical'}: <code className="font-mono font-semibold text-foreground">{normTestResult.canonicalEmail}</code>
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {normTestResult.isDisposable ? (
                                <Badge variant="destructive" className="text-[10px]">
                                  <AlertTriangle className="size-3" aria-hidden="true" />
                                  {zh ? '一次性域名 · 拦截体验积分' : 'Disposable domain · Bonus blocked'}
                                </Badge>
                              ) : (
                                <Badge variant="success" className="text-[10px]">
                                  <CheckCircle2 className="size-3" aria-hidden="true" />
                                  {zh ? '域名允许（非已知临时邮箱）' : 'Domain eligible (not disposable)'}
                                </Badge>
                              )}
                              {normTestResult.foldedGoogle ? (
                                <Badge variant="info" className="text-[10px]">
                                  {zh ? '已折叠 Gmail/Googlemail 点号' : 'Google dot/domain folded'}
                                </Badge>
                              ) : null}
                              {normTestResult.strippedPlusTag ? (
                                <Badge variant="info" className="text-[10px]">
                                  {zh ? '已剥离 +tag 别名' : '+tag alias stripped'}
                                </Badge>
                              ) : null}
                            </div>
                          </div>
                        ) : (
                          <p className="text-[11px] text-warning-ink">
                            {zh ? '请输入有效的邮箱格式以预览归一化结果。' : 'Enter a valid email address to preview canonicalization.'}
                          </p>
                        )
                      ) : null}
                    </div>
                  </CardContent>
                </Card>
              )
            })() : null}

            {/* Live 8-Language Transactional Mail HTML Sandbox Preview under Mail Group */}
            {currentGroup.id === 'mail' && mailPreview ? (
              <Card>
                <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <Eye className="size-4 text-info-ink" aria-hidden="true" />
                      {t('settings.mailPreviewTitle')}
                    </CardTitle>
                    <CardDescription className="text-xs">{t('settings.mailPreviewDesc')}</CardDescription>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <NativeSelect
                      size="sm"
                      aria-label={zh ? '预览模板类型' : 'Preview template'}
                      wrapperClassName="w-36"
                      value={mailPreviewKind}
                      onChange={e => setMailPreviewKind(e.target.value as MailPreviewKind)}
                    >
                      {MAIL_PREVIEW_KINDS.map(k => (
                        <option key={k.id} value={k.id}>
                          {locale === 'zh' ? k.zh : k.en}
                        </option>
                      ))}
                    </NativeSelect>
                    <NativeSelect
                      size="sm"
                      aria-label={zh ? '预览语言' : 'Preview language'}
                      wrapperClassName="w-40"
                      value={mailPreviewLocale}
                      onChange={e => setMailPreviewLocale(e.target.value as MailPreviewLocale)}
                    >
                      {MAIL_PREVIEW_LOCALES.map(l => (
                        <option key={l.code} value={l.code}>
                          {l.label}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  <div className="rounded-lg bg-muted/45 px-3 py-1.5 text-xs text-muted-foreground">
                    <strong className="text-foreground">{zh ? '邮件主题' : 'Subject'}:</strong> {mailPreview.subject}
                  </div>
                  <iframe
                    title={zh ? '事务邮件 HTML 沙箱预览' : 'Transactional email HTML preview'}
                    sandbox=""
                    srcDoc={mailPreview.html}
                    className="h-[360px] w-full rounded-[var(--radius-card)] border border-border bg-white"
                  />
                </CardContent>
              </Card>
            ) : null}

            {/* Infrastructure Binding Status & Custom KV under Custom Runtime KV group */}
            {currentGroup.customRenderer === 'custom-kv' || currentGroup.id === 'custom_kv' ? (
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">{zh ? 'Cloudflare 运行时绑定（只读）' : 'Cloudflare Bindings (Read-Only)'}</CardTitle>
                    <CardDescription>{zh ? '直接从运行时环境变量探测，无法通过表单修改。' : 'Detected directly from runtime env.'}</CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-wrap gap-2">
                    <Badge variant={data.infraStatus.d1Connected ? 'success' : 'secondary'}>
                      D1: {data.infraStatus.d1Connected ? (zh ? '已连接' : 'Connected') : (zh ? '未绑定' : 'Unbound')}
                    </Badge>
                    <Badge variant={data.infraStatus.r2Connected ? 'success' : 'secondary'}>
                      R2 Media: {data.infraStatus.r2Connected ? (zh ? '已绑定' : 'Connected') : (zh ? '未绑定' : 'Unbound')}
                    </Badge>
                    <Badge variant={data.infraStatus.cloudflareMailBinding ? 'success' : 'secondary'}>
                      Email Routing: {data.infraStatus.cloudflareMailBinding ? (zh ? '已绑定' : 'Bound') : (zh ? '未绑定' : 'Unbound')}
                    </Badge>
                    <Badge variant={data.infraStatus.turnstileSecretConfigured ? 'success' : 'secondary'}>
                      Turnstile: {data.infraStatus.turnstileSecretConfigured ? (zh ? '已配置' : 'Configured') : (zh ? '未设置' : 'Unset')}
                    </Badge>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">{zh ? '自定义特性开关 (custom.*)' : 'Custom Feature Flags (custom.*)'}</CardTitle>
                    <CardDescription>{zh ? '可通过运行时配置读取的非加密字符串键值。' : 'Non-secret string values accessible via runtime config.'}</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {Object.entries(mergedCustomKv).map(([k, v]) => (
                      <div key={k} className="flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-1.5 text-xs">
                        <span className="truncate font-mono">{k} = {v}</span>
                        {canWrite && data.canPersist ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={`${zh ? '删除' : 'Remove'} ${k}`}
                            onClick={() => setDraftCustomKv(prev => ({ ...prev, [k]: null }))}
                          >
                            <Trash2 className="size-3.5 text-destructive-ink" aria-hidden="true" />
                          </Button>
                        ) : null}
                      </div>
                    ))}
                    {canWrite && data.canPersist ? (
                      <div className="flex gap-2">
                        <Input
                          value={newKvKey}
                          onChange={e => setNewKvKey(e.target.value)}
                          placeholder="custom.banner_text"
                          className="h-8 font-mono text-xs"
                        />
                        <Input
                          value={newKvVal}
                          onChange={e => setNewKvVal(e.target.value)}
                          placeholder={zh ? '键值' : 'Value'}
                          className="h-8 text-xs"
                        />
                        <Button type="button" size="sm" className="h-8" onClick={addCustomKvEntry}>
                          <Plus className="size-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              </div>
            ) : null}

            {/* Runtime infrastructure binding read-only snapshot for groups that depend on runtime bindings */}
            {['auth', 'payments', 'mail', 'storage_ai', 'support_widget', 'ops_notify'].includes(currentGroup.id) ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] bg-muted/30 px-3.5 py-2.5 text-xs ring-1 ring-foreground/8">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-muted-foreground">
                    {zh ? '运行时绑定状态（只读）：' : 'Runtime bindings (read-only):'}
                  </span>
                  <Badge variant={data.infraStatus.d1Connected ? 'success' : 'secondary'}>
                    D1 {data.infraStatus.d1Connected ? (zh ? '已连接' : 'Connected') : (zh ? '未绑定' : 'Unbound')}
                  </Badge>
                  <Badge variant={data.infraStatus.r2Connected ? 'success' : 'secondary'}>
                    R2 {data.infraStatus.r2Connected ? (zh ? '已绑定' : 'Connected') : (zh ? '未绑定' : 'Unbound')}
                  </Badge>
                  <Badge variant={data.infraStatus.cloudflareMailBinding ? 'success' : 'secondary'}>
                    Email Routing {data.infraStatus.cloudflareMailBinding ? (zh ? '已绑定' : 'Bound') : (zh ? '未绑定' : 'Unbound')}
                  </Badge>
                  <Badge variant={data.infraStatus.turnstileSecretConfigured ? 'success' : 'secondary'}>
                    Turnstile {data.infraStatus.turnstileSecretConfigured ? (zh ? '已配置' : 'Configured') : (zh ? '未设置' : 'Unset')}
                  </Badge>
                </div>
                <span className="text-[11px] text-muted-foreground">
                  {zh ? '平台环境实时探测，不由表单修改' : 'Live runtime env probe — not changed by form'}
                </span>
              </div>
            ) : null}

            {/* Upstream Webhook & key checklist after payment saves */}
            {currentGroup.id === 'payments' ? (
              <Card>
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-sm">
                      {zh ? '上游 Webhook 与密钥核对清单' : 'Upstream Webhook & Key Verification Checklist'}
                    </CardTitle>
                    <div className="flex items-center gap-2">
                      <Badge variant={paymentEnv === 'live' ? 'success' : 'warning'}>
                        {zh ? '环境' : 'Env'}: {paymentEnv}
                      </Badge>
                      {canTest && data.testSpecs.some(spec => spec.id === 'test.payments') ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 gap-1 text-xs"
                          onClick={() => {
                            const spec = data.testSpecs.find(item => item.id === 'test.payments')
                            if (spec) setActiveTestSpec(spec)
                          }}
                        >
                          <FlaskConical className="size-3" aria-hidden="true" />
                          {zh ? '测试支付密钥' : 'Test Payment Keys'}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  <CardDescription className="text-xs leading-relaxed">
                    {zh
                      ? '保存支付密钥后，请在对应支付商后台把 Webhook 地址配置为下列当前站点地址，并逐项核对密钥已就绪（环境需与 COMMERCE_MODE 一致）。'
                      : 'After saving payment keys, register these exact webhook URLs in each provider dashboard and verify key readiness below (matching COMMERCE_MODE).'}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-2">
                    {(
                      [
                        { provider: 'Waffo Pancake', path: '/api/commerce/webhooks/waffo', enabled: settingValue('WAFFO_ENABLED') === 'true', keys: ['WAFFO_MERCHANT_ID', 'WAFFO_STORE_ID', 'WAFFO_PRIVATE_KEY', 'WAFFO_WEBHOOK_PUBLIC_KEY'] },
                        { provider: 'Dodo Payments', path: '/api/commerce/webhooks/dodo', enabled: settingValue('DODO_ENABLED') === 'true', keys: ['DODO_API_KEY', 'DODO_WEBHOOK_SECRET', 'DODO_BUSINESS_ID'] },
                        { provider: 'Stripe', path: '/api/commerce/webhooks/stripe', enabled: settingValue('STRIPE_ENABLED') === 'true', keys: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'] },
                      ] as const
                    ).map(item => {
                      const origin = typeof window !== 'undefined' ? window.location.origin : ''
                      const fullUrl = `${origin}${item.path}`
                      return (
                        <div
                          key={item.provider}
                          className={cn(
                            'space-y-2 rounded-[var(--radius-card)] p-3 ring-1',
                            item.enabled ? 'bg-primary/6 ring-primary-ink/25' : 'bg-muted/25 ring-foreground/8',
                          )}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                              <span>{item.provider}</span>
                              <Badge variant={item.enabled ? 'success' : 'secondary'} className="text-[10px]">
                                {item.enabled ? (zh ? '已启用' : 'Enabled') : (zh ? '未启用' : 'Disabled')}
                              </Badge>
                            </div>
                            <span className="text-[11px] text-muted-foreground">
                              {zh ? `密钥 ${item.keys.filter(k => Boolean(settingValue(k).trim())).length}/${item.keys.length} 已就绪` : `${item.keys.filter(k => Boolean(settingValue(k).trim())).length}/${item.keys.length} keys configured`}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 rounded-md bg-background px-2.5 py-1.5 ring-1 ring-foreground/8">
                            <code className="min-w-0 flex-1 break-all font-mono text-[11px] text-foreground">{fullUrl}</code>
                            <CopyButton value={fullUrl} />
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {item.keys.map(k => {
                              const ready = Boolean(settingValue(k).trim())
                              const source = data.values[k]?.source
                              return (
                                <Badge key={k} variant={ready ? 'outline' : 'warning'} className="font-mono text-[10px]">
                                  {k}: {ready ? (source === 'env' ? (zh ? '环境变量' : 'env') : (zh ? '已配置' : 'set')) : (zh ? '缺失' : 'missing')}
                                </Badge>
                              )
                            })}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {zh
                      ? '提示：Waffo 自定义 Webhook 公钥模式需同时开启 STARTER_WAFFO_CUSTOM_WEBHOOK_KEY=true；Stripe 需固定 API 版本与签名密钥一致。所有密钥输入框在保存前均可先点击右上角「测试支付密钥」在线验证。'
                      : 'Tip: Waffo custom webhook key mode also needs STARTER_WAFFO_CUSTOM_WEBHOOK_KEY=true. Always run the key test with your unsaved edits before saving live credentials.'}
                  </p>
                </CardContent>
              </Card>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Floating Frosted Sticky Save Bar */}
      {dirtyCount > 0 && canWrite && data.canPersist ? (
        <div className="fixed inset-x-0 bottom-4 z-40 mx-auto flex w-[min(36rem,calc(100%-2rem))] items-center justify-between gap-3 rounded-[var(--radius-card)] bg-popover/92 px-4 py-2.5 shadow-xl ring-1 ring-foreground/12 backdrop-blur-xl">
          <div className="flex items-center gap-2 text-xs font-medium text-foreground">
            <Badge variant="warning" className="text-[10px]">
              {dirtyCount}
            </Badge>
            <span>{t('common.unsavedChanges')}</span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() => {
                setDraftValues({})
                setDraftCustomKv({})
              }}
            >
              {t('common.discard')}
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              disabled={saveMutation.isPending}
              onClick={() => saveMutation.mutate({ values: draftValues, customKv: draftCustomKv })}
            >
              <Save className="size-3.5" aria-hidden="true" />
              {t('common.save')}
            </Button>
          </div>
        </div>
      ) : null}

      <DirtyRouteGuard dirty={dirtyCount > 0} locale={locale} />

      <SettingsTestDialog
        open={Boolean(activeTestSpec)}
        onOpenChange={open => { if (!open) setActiveTestSpec(null) }}
        spec={activeTestSpec}
        unsavedOverrides={draftValues}
        previewContext={testPreviewContext}
        locale={locale}
        renderMailPreview={async ({ kind, language }) => {
          return adminFetch<{ subject: string; html: string; engine: string }>('/api/admin/settings/mail-preview', {
            method: 'POST',
            body: {
              kind,
              language,
              brandName: effectiveValue('BRAND_NAME') || effectiveValue('SITE_TITLE') || undefined,
              brandLogoUrl: effectiveValue('BRAND_LOGO_URL') || undefined,
              supportEmail: effectiveValue('SUPPORT_EMAIL') || undefined,
            },
          })
        }}
        onRunTest={payload =>
          adminFetch<SettingTestResult>('/api/admin/settings/test', {
            method: 'POST',
            body: payload,
          })
        }
      />
    </div>
  )
}
