import type { RuntimeConfigStore } from '../kernel/runtime-config.ts'
import type {
  ApprovalPendingNotice,
  BillingReviewNotice,
  ChargeRefundedNotice,
  ChargeSettledNotice,
  OpsNotifyChannel,
  OpsNotifyDispatcher,
  OpsNotifyTestResult,
  TicketCreatedNotice,
  WaitlistMilestoneNotice,
} from './control-plane/notify-port.ts'

const PRIVATE_HOSTNAME_PATTERNS: readonly RegExp[] = [
  /^localhost$/i,
  /^metadata\.goog$/i,
  /\.metadata\.goog$/i,
  /\.local$/i,
  /\.internal$/i,
  /\.localhost$/i,
]

function isPrivateOrReservedIpv4(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) return true
  if (a === 0) return true // 0.0.0.0/8
  if (a === 10) return true // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true // 203.0.113.0/24
  if (a >= 224) return true // multicast / reserved / broadcast
  return false
}

function parseIpv4Quad(host: string): [number, number, number, number] | null {
  const parts = host.split('.')
  if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p))) return null
  const nums = parts.map(Number) as [number, number, number, number]
  if (nums.some(n => n < 0 || n > 255)) return null
  return nums
}

function parseIpv6Hextets(rawHost: string): number[] | null {
  const host = rawHost.split('%')[0] ?? rawHost
  if (!host || host.includes(':::')) return null
  const halves = host.split('::')
  if (halves.length > 2) return null

  const parsePart = (part: string): number[] | null => {
    if (!part) return []
    const tokens = part.split(':')
    const out: number[] = []
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!
      if (token.includes('.')) {
        if (i !== tokens.length - 1) return null
        const quad = parseIpv4Quad(token)
        if (!quad) return null
        out.push((quad[0] << 8) | quad[1], (quad[2] << 8) | quad[3])
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(token)) return null
        out.push(Number.parseInt(token, 16))
      }
    }
    return out
  }

  const left = parsePart(halves[0]!)
  if (!left) return null
  if (halves.length === 1) {
    return left.length === 8 ? left : null
  }
  const right = parsePart(halves[1]!)
  if (!right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

function isPrivateOrReservedIpv6(host: string): boolean {
  const h = parseIpv6Hextets(host)
  if (!h) return true // Reject unparseable IPv6 forms conservatively.
  const allZero = h.every(v => v === 0)
  if (allZero) return true // ::
  if (h.slice(0, 7).every(v => v === 0) && h[7] === 1) return true // ::1 loopback
  // IPv4-mapped ::ffff:0:0/96 (both dotted ::ffff:169.254.169.254 and hex ::ffff:a9fe:a9fe)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    return isPrivateOrReservedIpv4((h[6]! >> 8) & 0xff, h[6]! & 0xff, (h[7]! >> 8) & 0xff, h[7]! & 0xff)
  }
  // IPv4-compatible ::/96
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return true
  }
  // NAT64 well-known prefix 64:ff9b::/96
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return isPrivateOrReservedIpv4((h[6]! >> 8) & 0xff, h[6]! & 0xff, (h[7]! >> 8) & 0xff, h[7]! & 0xff)
  }
  // 6to4 2002::/16 carrying embedded IPv4
  if (h[0] === 0x2002) {
    return isPrivateOrReservedIpv4((h[1]! >> 8) & 0xff, h[1]! & 0xff, (h[2]! >> 8) & 0xff, h[2]! & 0xff)
  }
  if ((h[0]! & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((h[0]! & 0xffc0) === 0xfec0) return true // fec0::/10 site-local
  if ((h[0]! & 0xfe00) === 0xfc00) return true // fc00::/7 ULA
  if ((h[0]! & 0xff00) === 0xff00) return true // ff00::/8 multicast
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true // 100::/64 discard
  return false
}

function isPrivateOrReservedHost(host: string): boolean {
  if (!host || host.includes('..')) return true
  if (PRIVATE_HOSTNAME_PATTERNS.some(pattern => pattern.test(host))) return true
  if (host.includes(':')) return isPrivateOrReservedIpv6(host)
  const ipv4 = parseIpv4Quad(host)
  if (ipv4) return isPrivateOrReservedIpv4(ipv4[0], ipv4[1], ipv4[2], ipv4[3])
  if (!host.includes('.')) return true
  return false
}

/**
 * SSRF guard for outbound admin webhooks and test endpoints:
 * strictly enforces HTTPS, forbids embedded credentials, and rejects loopback/private/link-local/metadata hosts.
 */
export function assertSafeOutboundUrl(raw: string, label = 'URL'): URL {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    throw new Error(`Invalid ${label}.`)
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${label} must use https://.`)
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not contain embedded credentials.`)
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (isPrivateOrReservedHost(host)) {
    throw new Error(`${label} targets a restricted or private host.`)
  }
  return parsed
}

const encoder = new TextEncoder()

async function hmacSha256Base64(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)))
  let binary = ''
  for (let i = 0; i < sig.length; i += 1) binary += String.fromCharCode(sig[i]!)
  return btoa(binary)
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)))
  return Array.from(sig, b => b.toString(16).padStart(2, '0')).join('')
}

function escapeTelegramHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function formatMoney(amountMinor: number | null, currency: string): string {
  if (amountMinor === null || !Number.isFinite(amountMinor)) return currency
  return `${(amountMinor / 100).toFixed(2)} ${currency.toUpperCase()}`
}

interface ResolvedNotifyValues {
  enabled: boolean
  onPayment: boolean
  onRefund: boolean
  onReview: boolean
  onTicket: boolean
  onApproval: boolean
  onWaitlist: boolean
  telegramToken: string
  telegramChatId: string
  feishuUrl: string
  feishuSecret: string
  wecomUrl: string
  discordUrl: string
  webhookUrl: string
  webhookSecret: string
}

function readNotifyValues(values: Record<string, string | undefined>): ResolvedNotifyValues {
  const flag = (key: string, defaultOn: boolean) => {
    const raw = values[key]?.trim().toLowerCase()
    if (raw === 'true' || raw === '1') return true
    if (raw === 'false' || raw === '0') return false
    return defaultOn
  }
  return {
    enabled: flag('OPS_NOTIFY_ENABLED', false),
    onPayment: flag('OPS_NOTIFY_ON_PAYMENT', true),
    onRefund: flag('OPS_NOTIFY_ON_REFUND', true),
    onReview: flag('OPS_NOTIFY_ON_REVIEW', true),
    onTicket: flag('OPS_NOTIFY_ON_TICKET', true),
    onApproval: flag('OPS_NOTIFY_ON_APPROVAL', true),
    onWaitlist: flag('OPS_NOTIFY_ON_WAITLIST', false),
    telegramToken: values.OPS_NOTIFY_TELEGRAM_BOT_TOKEN?.trim() ?? '',
    telegramChatId: values.OPS_NOTIFY_TELEGRAM_CHAT_ID?.trim() ?? '',
    feishuUrl: values.OPS_NOTIFY_FEISHU_WEBHOOK_URL?.trim() ?? '',
    feishuSecret: values.OPS_NOTIFY_FEISHU_SECRET?.trim() ?? '',
    wecomUrl: values.OPS_NOTIFY_WECOM_WEBHOOK_URL?.trim() ?? '',
    discordUrl: values.OPS_NOTIFY_DISCORD_WEBHOOK_URL?.trim() ?? '',
    webhookUrl: values.OPS_NOTIFY_WEBHOOK_URL?.trim() ?? '',
    webhookSecret: values.OPS_NOTIFY_WEBHOOK_SECRET?.trim() ?? '',
  }
}

async function sendTelegram(
  token: string,
  chatId: string,
  title: string,
  lines: readonly string[],
  fetcher: typeof fetch,
): Promise<{ ok: boolean; status: number }> {
  if (!/^\d{5,20}:[A-Za-z0-9_-]{20,80}$/.test(token)) {
    throw new Error('Telegram Bot Token format is invalid.')
  }
  if (!/^-?\d{4,24}$/.test(chatId)) {
    throw new Error('Telegram Chat ID must be a numeric identifier.')
  }
  const text = `<b>${escapeTelegramHtml(title)}</b>\n${lines.map(escapeTelegramHtml).join('\n')}`
  const res = await fetcher(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
  })
  return { ok: res.ok, status: res.status }
}

function nonZeroBusinessCode(value: unknown): boolean {
  if (value === undefined || value === null || value === '' || typeof value === 'boolean') return false
  const num = Number(value)
  return Number.isFinite(num) ? num !== 0 : false
}

async function readBotWebhookOutcome(
  res: Response,
  kind: 'feishu' | 'wecom',
): Promise<{ ok: boolean; status: number }> {
  const text = await res.text().catch(() => '')
  let parsed: Record<string, unknown> | null = null
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null
  } catch {
    parsed = null
  }
  let upstreamCode: string | undefined
  if (kind === 'feishu') {
    if (nonZeroBusinessCode(parsed?.code)) upstreamCode = String(Number(parsed?.code))
    else if (nonZeroBusinessCode(parsed?.StatusCode)) upstreamCode = String(Number(parsed?.StatusCode))
  } else if (nonZeroBusinessCode(parsed?.errcode)) {
    upstreamCode = String(Number(parsed?.errcode))
  }
  const ok = res.ok && upstreamCode === undefined
  if (!ok) {
    // Redacted log: HTTP status and numeric upstream error code only (no URL, secret, or content).
    console.warn(JSON.stringify({
      event: 'ops_notify_webhook_rejected',
      channel: kind,
      status: res.status,
      ...(upstreamCode ? { upstreamCode } : {}),
    }))
  }
  return { ok, status: res.status }
}

async function sendFeishu(
  urlRaw: string,
  secret: string,
  title: string,
  lines: readonly string[],
  fetcher: typeof fetch,
): Promise<{ ok: boolean; status: number }> {
  const url = assertSafeOutboundUrl(urlRaw, 'Feishu webhook URL')
  const timestamp = String(Math.floor(Date.now() / 1000))
  const body: Record<string, unknown> = {
    msg_type: 'text',
    content: { text: `${title}\n${lines.join('\n')}` },
  }
  if (secret) {
    // Feishu custom bot signing uses HMAC-SHA256 with key = `${timestamp}\n${secret}` and empty data.
    body.timestamp = timestamp
    body.sign = await hmacSha256Base64(`${timestamp}\n${secret}`, '')
  }
  const res = await fetcher(url.href, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return readBotWebhookOutcome(res, 'feishu')
}

async function sendWecom(
  urlRaw: string,
  title: string,
  lines: readonly string[],
  fetcher: typeof fetch,
): Promise<{ ok: boolean; status: number }> {
  const url = assertSafeOutboundUrl(urlRaw, 'WeCom webhook URL')
  const res = await fetcher(url.href, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      msgtype: 'markdown',
      markdown: { content: `**${title}**\n${lines.join('\n')}` },
    }),
  })
  return readBotWebhookOutcome(res, 'wecom')
}

const DISCORD_WEBHOOK_HOSTS = new Set(['discord.com', 'www.discord.com', 'discordapp.com'])

async function sendDiscord(
  urlRaw: string,
  title: string,
  lines: readonly string[],
  fetcher: typeof fetch,
): Promise<{ ok: boolean; status: number }> {
  const url = assertSafeOutboundUrl(urlRaw, 'Discord webhook URL')
  if (!DISCORD_WEBHOOK_HOSTS.has(url.hostname.toLowerCase()) || !url.pathname.startsWith('/api/webhooks/')) {
    throw new Error('Discord webhook URL must be an official discord.com/api/webhooks/ endpoint.')
  }
  const res = await fetcher(url.href, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'FreeStack',
      embeds: [
        {
          title: title.slice(0, 256),
          description: lines.join('\n').slice(0, 4096),
          color: 0x8f2429,
          footer: { text: 'FreeStack Ops Notify' },
        },
      ],
    }),
  })
  return { ok: res.ok, status: res.status }
}

async function sendGenericWebhook(
  urlRaw: string,
  secret: string,
  eventType: string,
  payload: Record<string, unknown>,
  fetcher: typeof fetch,
): Promise<{ ok: boolean; status: number }> {
  const url = assertSafeOutboundUrl(urlRaw, 'Ops webhook URL')
  const timestamp = String(Math.floor(Date.now() / 1000))
  const serialized = JSON.stringify({ event: eventType, timestamp: Number(timestamp), data: payload })
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-A7s-Event': eventType,
    'X-A7s-Timestamp': timestamp,
  }
  if (secret) {
    headers['X-A7s-Signature'] = `sha256=${await hmacSha256Hex(secret, `${timestamp}.${serialized}`)}`
  }
  const res = await fetcher(url.href, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers,
    body: serialized,
  })
  return { ok: res.ok, status: res.status }
}

async function broadcastToConfiguredChannels(
  cfg: ResolvedNotifyValues,
  eventType: string,
  title: string,
  lines: readonly string[],
  payload: Record<string, unknown>,
  fetcher: typeof fetch,
): Promise<void> {
  if (!cfg.enabled) return
  const tasks: Promise<unknown>[] = []
  const track = (channel: string, run: () => Promise<{ ok: boolean; status: number }>) => {
    const logFailure = (status?: number) => {
      console.warn(JSON.stringify({
        event: 'ops_notify_broadcast_failed',
        channel,
        eventType,
        ...(status !== undefined ? { status } : {}),
      }))
    }
    tasks.push(
      run()
        .then(outcome => {
          if (!outcome.ok) logFailure(outcome.status)
        })
        .catch(() => logFailure()),
    )
  }
  if (cfg.telegramToken && cfg.telegramChatId) {
    track('telegram', () => sendTelegram(cfg.telegramToken, cfg.telegramChatId, title, lines, fetcher))
  }
  if (cfg.feishuUrl) {
    track('feishu', () => sendFeishu(cfg.feishuUrl, cfg.feishuSecret, title, lines, fetcher))
  }
  if (cfg.wecomUrl) {
    track('wecom', () => sendWecom(cfg.wecomUrl, title, lines, fetcher))
  }
  if (cfg.discordUrl) {
    track('discord', () => sendDiscord(cfg.discordUrl, title, lines, fetcher))
  }
  if (cfg.webhookUrl) {
    track('webhook', () => sendGenericWebhook(cfg.webhookUrl, cfg.webhookSecret, eventType, payload, fetcher))
  }
  if (tasks.length > 0) {
    await Promise.allSettled(tasks)
  }
}

export function createOpsNotifyDispatcher(
  store: RuntimeConfigStore,
  fetcher: typeof fetch = fetch,
): OpsNotifyDispatcher {
  async function loadConfig(overrides?: Record<string, string | null | undefined>) {
    const merged = await store.withOverrides(overrides ?? {})
    return readNotifyValues(merged)
  }

  return {
    async notifyChargeSettled(payload: ChargeSettledNotice) {
      try {
        const cfg = await loadConfig()
        if (!cfg.enabled || !cfg.onPayment) return
        const lines = [
          `Amount: ${formatMoney(payload.amountMinor, payload.currency)}`,
          `Provider: ${payload.provider} · SKU: ${payload.sku}`,
          `Order: ${payload.orderId}`,
          ...(payload.origin ? [`Link: ${payload.origin}/admin/orders?search=${encodeURIComponent(payload.orderId)}`] : []),
        ]
        await broadcastToConfiguredChannels(cfg, 'charge.settled', 'New payment received', lines, { ...payload }, fetcher)
      } catch {
        // Non-blocking ops notifications must never disrupt payment webhooks.
      }
    },

    async notifyChargeRefunded(payload: ChargeRefundedNotice) {
      try {
        const cfg = await loadConfig()
        if (!cfg.enabled || !cfg.onRefund) return
        const lines = [
          `Amount: ${formatMoney(payload.amountMinor, payload.currency)}`,
          `Provider: ${payload.provider} · Refund: ${payload.refundRef}`,
          `Order: ${payload.orderId}`,
          ...(payload.origin ? [`Link: ${payload.origin}/admin/orders?search=${encodeURIComponent(payload.orderId)}`] : []),
        ]
        await broadcastToConfiguredChannels(cfg, 'charge.refunded', 'Order refunded', lines, { ...payload }, fetcher)
      } catch {
        // Silent failure isolation.
      }
    },

    async notifyBillingReview(payload: BillingReviewNotice) {
      try {
        const cfg = await loadConfig()
        if (!cfg.enabled || !cfg.onReview) return
        const lines = [
          `Kind: ${payload.kind} · Provider: ${payload.provider}`,
          `Reason: ${payload.reason}`,
          `Ref: ${payload.ref}`,
          ...(payload.origin ? [`Link: ${payload.origin}/admin/reviews`] : []),
        ]
        await broadcastToConfiguredChannels(cfg, 'billing.review', 'Billing review requires attention', lines, { ...payload }, fetcher)
      } catch {
        // Silent failure isolation.
      }
    },

    async notifyTicketCreated(payload: TicketCreatedNotice) {
      try {
        const cfg = await loadConfig()
        if (!cfg.enabled || !cfg.onTicket) return
        const lines = [
          `Subject: ${payload.subject}`,
          `Category: ${payload.category} · Priority: ${payload.priority}`,
          ...(payload.origin ? [`Link: ${payload.origin}/admin/tickets?id=${encodeURIComponent(payload.ticketId)}`] : []),
        ]
        await broadcastToConfiguredChannels(cfg, 'ticket.created', 'New support ticket', lines, { ...payload }, fetcher)
      } catch {
        // Silent failure isolation.
      }
    },

    async notifyApprovalPending(payload: ApprovalPendingNotice) {
      try {
        const cfg = await loadConfig()
        if (!cfg.enabled || !cfg.onApproval) return
        const lines = [
          `Agent: ${payload.agentName} · Risk: ${payload.risk}`,
          `Operation: ${payload.operationId}`,
          `Reason: ${payload.reason}`,
          `Review: ${payload.reviewUrl}`,
        ]
        await broadcastToConfiguredChannels(cfg, 'agent.approval_pending', 'Admin Agent approval required', lines, { ...payload }, fetcher)
      } catch {
        // Silent failure isolation.
      }
    },

    async notifyWaitlistMilestone(payload: WaitlistMilestoneNotice) {
      try {
        const cfg = await loadConfig()
        if (!cfg.enabled || !cfg.onWaitlist) return
        const lines = [
          `Total leads: ${payload.totalCount}`,
          `Latest source: ${payload.source}`,
          ...(payload.origin ? [`Link: ${payload.origin}/admin/waitlist`] : []),
        ]
        await broadcastToConfiguredChannels(cfg, 'waitlist.milestone', 'Waitlist milestone reached', lines, { ...payload }, fetcher)
      } catch {
        // Silent failure isolation.
      }
    },

    async sendTest(
      channel: OpsNotifyChannel,
      overrides?: Record<string, string | null | undefined>,
      customMessage?: string,
    ): Promise<OpsNotifyTestResult> {
      const started = Date.now()
      // Always route overrides through RuntimeConfigStore.withOverrides() so SSRF endpoint-secret guards run.
      const cfg = await loadConfig(overrides)
      const message = (customMessage?.trim() || 'FreeStack operational notification test').slice(0, 240)
      const lines = [message, `Channel: ${channel}`, `Timestamp: ${new Date().toISOString()}`]

      try {
        let outcome: { ok: boolean; status: number }
        if (channel === 'telegram') {
          if (!cfg.telegramToken || !cfg.telegramChatId) {
            return {
              ok: false,
              channel,
              latencyMs: Date.now() - started,
              summary: 'Configure both Telegram Bot Token and Chat ID before testing.',
            }
          }
          outcome = await sendTelegram(cfg.telegramToken, cfg.telegramChatId, '[Test] FreeStack Ops Notify', lines, fetcher)
        } else if (channel === 'feishu') {
          if (!cfg.feishuUrl) {
            return {
              ok: false,
              channel,
              latencyMs: Date.now() - started,
              summary: 'Configure Feishu Webhook URL before testing.',
            }
          }
          outcome = await sendFeishu(cfg.feishuUrl, cfg.feishuSecret, '[Test] FreeStack Ops Notify', lines, fetcher)
        } else if (channel === 'wecom') {
          if (!cfg.wecomUrl) {
            return {
              ok: false,
              channel,
              latencyMs: Date.now() - started,
              summary: 'Configure WeCom Webhook URL before testing.',
            }
          }
          outcome = await sendWecom(cfg.wecomUrl, '[Test] FreeStack Ops Notify', lines, fetcher)
        } else if (channel === 'discord') {
          if (!cfg.discordUrl) {
            return {
              ok: false,
              channel,
              latencyMs: Date.now() - started,
              summary: 'Configure Discord Webhook URL before testing.',
            }
          }
          outcome = await sendDiscord(cfg.discordUrl, '[Test] FreeStack Ops Notify', lines, fetcher)
        } else {
          if (!cfg.webhookUrl) {
            return {
              ok: false,
              channel,
              latencyMs: Date.now() - started,
              summary: 'Configure Generic Webhook URL before testing.',
            }
          }
          outcome = await sendGenericWebhook(
            cfg.webhookUrl,
            cfg.webhookSecret,
            'ops.test',
            { message, channel },
            fetcher,
          )
        }
        return {
          ok: outcome.ok,
          channel,
          status: outcome.status,
          latencyMs: Date.now() - started,
          summary: outcome.ok
            ? `Delivered test notification via ${channel} (HTTP ${outcome.status}).`
            : `Upstream ${channel} endpoint rejected request (HTTP ${outcome.status} or non-zero business code).`,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : ''
        const safeStaticMessage =
          /^(?:Configure .+ before testing\.|Telegram Bot Token format is invalid\.|Telegram Chat ID must be a numeric identifier\.|Discord webhook URL must be an official discord\.com\/api\/webhooks\/ endpoint\.|Invalid (?:Feishu webhook |WeCom webhook |Discord webhook |Ops webhook )?URL\.|(?:Feishu webhook |WeCom webhook |Discord webhook |Ops webhook )?URL (?:must use https:\/\/|must not contain embedded credentials|targets a restricted or private host)\.)$/.test(
            message,
          )
            ? message
            : 'Outbound notification request failed (network, TLS, or timeout).'
        return {
          ok: false,
          channel,
          latencyMs: Date.now() - started,
          summary: safeStaticMessage,
        }
      }
    },
  }
}
