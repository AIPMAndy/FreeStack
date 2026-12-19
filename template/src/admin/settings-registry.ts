import type { SettingGroupSchema, SettingTestSpec } from '../kernel/contracts.ts'
import { collectAdminTestSpecs, collectSettingGroups } from '../kernel/module-registry.ts'
import { THEME_PRESETS } from '../theme.ts'

/**
 * 10 modular runtime configuration groups covering core, appearance, auth, payments, mail, AI/storage, analytics, ops notifications, and agent controls:
 * 1. general          2. appearance       3. analytics      4. auth         5. payments
 * 6. mail             7. storage_ai       8. support_widget 9. ops_notify   10. custom_kv
 *
 * All infrastructure root keys remain locked inside `PROTECTED_CONFIG_KEYS` in `kernel/runtime-config.ts`.
 * Payment provider order strictly follows: Waffo Pancake -> Dodo Payments -> Stripe.
 */
export const ADMIN_SETTING_GROUPS: readonly SettingGroupSchema[] = [
  {
    id: 'general',
    label: 'General & Brand',
    description: 'Site identity, brand logo, default locale, and customer contact details.',
    order: 10,
    fields: [
      { key: 'SITE_TITLE', label: 'Site title', type: 'string', publicVisible: true, placeholder: 'My Product' },
      { key: 'SITE_SUBTITLE', label: 'Site subtitle', type: 'string', publicVisible: true, placeholder: 'Fast, reliable cloud tools' },
      { key: 'BRAND_NAME', label: 'Brand name', description: 'Used in transactional emails and public headers.', type: 'string', publicVisible: true, placeholder: 'Acme Studio' },
      { key: 'BRAND_LOGO_URL', label: 'Brand logo URL', description: 'HTTPS raster PNG/WebP URL (SVG is automatically omitted in emails).', type: 'url', publicVisible: true, placeholder: 'https://example.com/logo.png' },
      {
        key: 'DEFAULT_LOCALE',
        label: 'Default locale',
        type: 'select',
        publicVisible: true,
        defaultValue: 'en',
        options: [
          { label: 'English (en)', value: 'en' },
          { label: '简体中文 (zh)', value: 'zh' },
          { label: '日本語 (ja)', value: 'ja' },
          { label: '한국어 (ko)', value: 'ko' },
          { label: 'Deutsch (de)', value: 'de' },
          { label: 'Français (fr)', value: 'fr' },
          { label: 'Español (es)', value: 'es' },
          { label: 'Português (pt)', value: 'pt' },
        ],
      },
      { key: 'SUPPORT_EMAIL', label: 'Public support email', type: 'string', publicVisible: true, placeholder: 'support@example.com' },
    ],
  },
  {
    id: 'appearance',
    label: 'Appearance & DESIGN.md',
    description: 'Preview and persist curated MIT design languages instantly with zero-FOUC SSR.',
    order: 20,
    customRenderer: 'appearance-gallery',
    fields: [
      {
        key: 'THEME_PRESET',
        label: 'Active design language',
        type: 'select',
        publicVisible: true,
        instantSave: true,
        defaultValue: 'vercel',
        options: THEME_PRESETS.map(p => ({ label: p.label, value: p.id })),
      },
      {
        key: 'THEME_MODE',
        label: 'Color mode',
        type: 'select',
        publicVisible: true,
        instantSave: true,
        defaultValue: 'system',
        options: [
          { label: 'Follow System', value: 'system' },
          { label: 'Light', value: 'light' },
          { label: 'Dark', value: 'dark' },
        ],
      },
      {
        key: 'ADMIN_SIDEBAR_DEFAULT',
        label: 'Admin sidebar default state',
        type: 'select',
        instantSave: true,
        defaultValue: 'expanded',
        options: [
          { label: 'Expanded', value: 'expanded' },
          { label: 'Collapsed', value: 'collapsed' },
        ],
      },
    ],
  },
  {
    id: 'analytics',
    label: 'A7s Analytics & Tracking',
    description: 'First-party human/AI traffic analytics, cookieless mode, and optional GA4 tag.',
    order: 30,
    testAction: 'test.a7s',
    fields: [
      { key: 'A7S_ENABLED', label: 'Enable A7s Analytics collection', type: 'boolean', publicVisible: true, defaultValue: false },
      { key: 'A7S_SITE_KEY', label: 'A7s public site key', description: 'Validated allowlist format `s_...`.', type: 'string', publicVisible: true, placeholder: 's_your_site_key' },
      { key: 'A7S_COOKIELESS', label: 'Cookieless privacy mode', type: 'boolean', publicVisible: true, defaultValue: true },
      { key: 'A7S_DOMAIN', label: 'Registered site hostname', type: 'string', placeholder: 'app.example.com' },
      { key: 'A7S_SITE_ID', label: 'A7s Site ID', type: 'string', placeholder: 'st_...' },
      { key: 'A7S_STATS_API_KEY', label: 'A7s Stats read-only API key', type: 'secret', secret: true },
      { key: 'A7S_LIVE_VERIFIED_FROM', label: 'Verified live data start date (YYYY-MM-DD)', type: 'string', placeholder: '2026-01-01' },
      { key: 'GA4_MEASUREMENT_ID', label: 'Optional GA4 Measurement ID', description: 'Validated allowlist format `G-XXXXXXXXXX`.', type: 'string', publicVisible: true, placeholder: 'G-XXXXXXXXXX' },
    ],
  },
  {
    id: 'auth',
    label: 'Authentication & Access',
    description: 'Password login, Google OAuth / One Tap, teams, and non-privileged default sign-up role.',
    order: 40,
    testAction: 'test.google_oidc',
    fields: [
      { key: 'COMMERCE_PASSWORD_AUTH', label: 'Enable email + password auth', type: 'boolean', defaultValue: false },
      { key: 'COMMERCE_GOOGLE_ID', label: 'Google OAuth Client ID', type: 'string', publicVisible: true },
      { key: 'COMMERCE_GOOGLE_SECRET', label: 'Google OAuth Client Secret', type: 'secret', secret: true },
      { key: 'COMMERCE_GOOGLE_ONE_TAP', label: 'Enable Google One Tap', type: 'boolean', publicVisible: true, defaultValue: false },
      { key: 'COMMERCE_TEAMS', label: 'Enable team workspaces', type: 'boolean', defaultValue: false },
      { key: 'COMMERCE_AGENT', label: 'Enable end-user API / MCP tokens', type: 'boolean', defaultValue: false },
      {
        key: 'INITIAL_USER_ROLE',
        label: 'Initial sign-up role (non-admin only)',
        description: 'Optional custom non-privileged role assigned to new sign-ups. Roles containing `*` or `admin.*` are strictly rejected.',
        type: 'string',
        placeholder: 'Leave blank for standard user',
      },
      { key: 'TURNSTILE_SITE_KEY', label: 'Cloudflare Turnstile Site Key', description: 'Requires TURNSTILE_SECRET_KEY and TURNSTILE_HOSTNAMES in environment bindings to activate verification.', type: 'string', publicVisible: true },
      {
        key: 'EMAIL_ALIAS_NORMALIZATION_ENABLED',
        label: 'Enable canonical email alias lookup',
        description: 'Matches Gmail dots/plus-tags and whitelisted provider +tags for login lookup without rewriting legacy login hashes. Defaults to enabled.',
        type: 'boolean',
        defaultValue: true,
      },
      {
        key: 'AUTH_BLOCKED_EMAIL_DOMAINS',
        label: 'Extra disposable email domains blocked from bonus',
        description: 'Comma-separated domains merged with the built-in disposable blocklist for welcome bonus eligibility only (never blocks paid checkout).',
        type: 'string',
        placeholder: 'disposable1.example, disposable2.example',
      },
      {
        key: 'SIGNUP_BONUS_ENABLED',
        label: 'Enable verified signup bonus',
        description: 'Grants a one-time welcome credit bonus after email verification (or initial Google verified sign-up). Disabled by default.',
        type: 'boolean',
        defaultValue: false,
      },
      {
        key: 'SIGNUP_BONUS_CREDITS',
        label: 'Signup bonus credits',
        description: 'Number of welcome credits granted once per canonical email identity.',
        type: 'number',
        defaultValue: 20,
        showWhen: { key: 'SIGNUP_BONUS_ENABLED', equals: true },
      },
      {
        key: 'SIGNUP_BONUS_EXPIRY_DAYS',
        label: 'Signup bonus expiry days',
        description: 'Lifetime of signup bonus credit batches in days (default 30).',
        type: 'number',
        defaultValue: 30,
        showWhen: { key: 'SIGNUP_BONUS_ENABLED', equals: true },
      },
      {
        key: 'SIGNUP_BONUS_DAILY_CAP',
        label: 'Signup bonus daily cap',
        description: 'Maximum number of signup bonuses granted per UTC day (default 200).',
        type: 'number',
        defaultValue: 200,
        showWhen: { key: 'SIGNUP_BONUS_ENABLED', equals: true },
      },
    ],
  },
  {
    id: 'payments',
    label: 'Payments & Catalog',
    description: 'Provider priority: Waffo Pancake -> Dodo Payments -> Stripe. Supports redeem code feature gate.',
    order: 50,
    testAction: 'test.payments',
    fields: [
      // 1. Waffo Pancake
      { key: 'WAFFO_ENABLED', label: 'Enable Waffo Pancake checkout', type: 'boolean', defaultValue: false },
      { key: 'WAFFO_KEEP_EXISTING', label: 'Keep existing Waffo subscriptions active', type: 'boolean', defaultValue: true },
      { key: 'WAFFO_MERCHANT_ID', label: 'Waffo Merchant ID', type: 'string', showWhen: { key: 'WAFFO_ENABLED', equals: true } },
      { key: 'WAFFO_STORE_ID', label: 'Waffo Store ID', type: 'string', showWhen: { key: 'WAFFO_ENABLED', equals: true } },
      { key: 'WAFFO_PRIVATE_KEY', label: 'Waffo Private Key', type: 'secret', secret: true, showWhen: { key: 'WAFFO_ENABLED', equals: true } },
      { key: 'WAFFO_WEBHOOK_PUBLIC_KEY', label: 'Waffo Webhook Public Key', type: 'secret', secret: true, showWhen: { key: 'WAFFO_ENABLED', equals: true } },
      // 2. Dodo Payments
      { key: 'DODO_ENABLED', label: 'Enable Dodo Payments checkout', type: 'boolean', defaultValue: false },
      { key: 'DODO_KEEP_EXISTING', label: 'Keep existing Dodo subscriptions active', type: 'boolean', defaultValue: true },
      { key: 'DODO_BUSINESS_ID', label: 'Dodo Business ID', type: 'string', showWhen: { key: 'DODO_ENABLED', equals: true } },
      { key: 'DODO_API_KEY', label: 'Dodo API Key', type: 'secret', secret: true, showWhen: { key: 'DODO_ENABLED', equals: true } },
      { key: 'DODO_WEBHOOK_SECRET', label: 'Dodo Webhook Secret', type: 'secret', secret: true, showWhen: { key: 'DODO_ENABLED', equals: true } },
      // 3. Stripe
      { key: 'STRIPE_ENABLED', label: 'Enable Stripe checkout', type: 'boolean', defaultValue: false },
      { key: 'STRIPE_KEEP_EXISTING', label: 'Keep existing Stripe subscriptions active', type: 'boolean', defaultValue: true },
      { key: 'STRIPE_SECRET_KEY', label: 'Stripe Secret Key', type: 'secret', secret: true, showWhen: { key: 'STRIPE_ENABLED', equals: true } },
      { key: 'STRIPE_WEBHOOK_SECRET', label: 'Stripe Webhook Secret', type: 'secret', secret: true, showWhen: { key: 'STRIPE_ENABLED', equals: true } },
      // Catalog & Redeem switch
      { key: 'COMMERCE_REDEEM_ENABLED', label: 'Enable Redeem Codes module', type: 'boolean', defaultValue: false },
      { key: 'COMMERCE_CATALOG', label: 'Commerce Product Catalog (JSON)', type: 'json', placeholder: '{"defaultProvider":"waffo","products":[]}' },
    ],
  },
  {
    id: 'mail',
    label: 'Transactional Email',
    description: 'Cloudflare native Email Binding or REST API (zero third-party OAuth broker), Resend, or HTTPS SMTP relay.',
    order: 60,
    testAction: 'test.mail',
    fields: [
      {
        key: 'COMMERCE_MAIL_PROVIDER',
        label: 'Email provider',
        type: 'select',
        defaultValue: 'cloudflare',
        options: [
          { label: 'Cloudflare Email (Native Binding, auto-fallback REST)', value: 'cloudflare' },
          { label: 'Cloudflare Email REST API', value: 'cloudflare_rest' },
          { label: 'Resend API', value: 'resend' },
          { label: 'HTTPS SMTP Relay', value: 'smtp_relay' },
        ],
      },
      { key: 'COMMERCE_EMAIL_FROM', label: 'Sender address (From)', type: 'string', placeholder: 'noreply@example.com' },
      {
        key: 'COMMERCE_CF_EMAIL_ACCOUNT_ID',
        label: 'Cloudflare Account ID (Email REST)',
        description: '32-character hex Cloudflare Account ID used for Cloudflare Email Sending REST API (or automatic fallback when native binding is unbound).',
        type: 'string',
        placeholder: '0123456789abcdef0123456789abcdef',
        showWhen: { key: 'COMMERCE_MAIL_PROVIDER', in: ['cloudflare', 'cloudflare_rest'] },
      },
      {
        key: 'COMMERCE_CF_EMAIL_API_TOKEN',
        label: 'Cloudflare Email Sending API Token',
        description: 'Least-privilege Cloudflare API token scoped only to Account Email Sending: Edit (never reuse a full deployment token).',
        type: 'secret',
        secret: true,
        showWhen: { key: 'COMMERCE_MAIL_PROVIDER', in: ['cloudflare', 'cloudflare_rest'] },
      },
      {
        key: 'COMMERCE_RESEND_API_KEY',
        label: 'Resend API Key',
        type: 'secret',
        secret: true,
        showWhen: { key: 'COMMERCE_MAIL_PROVIDER', equals: 'resend' },
      },
      {
        key: 'COMMERCE_SMTP_RELAY_URL',
        label: 'HTTPS SMTP Relay URL',
        description: 'Changing this endpoint requires resupplying the relay bearer token in plaintext.',
        type: 'url',
        endpointSecretKeys: ['COMMERCE_SMTP_RELAY_TOKEN'],
        showWhen: { key: 'COMMERCE_MAIL_PROVIDER', equals: 'smtp_relay' },
      },
      {
        key: 'COMMERCE_SMTP_RELAY_TOKEN',
        label: 'SMTP Relay Bearer Token',
        type: 'secret',
        secret: true,
        showWhen: { key: 'COMMERCE_MAIL_PROVIDER', equals: 'smtp_relay' },
      },
    ],
  },
  {
    id: 'storage_ai',
    label: 'Storage (R2) & AI Providers',
    description: 'Native Cloudflare R2 binding status and BF16 / OpenRouter / EvoLink AI providers.',
    order: 70,
    testAction: 'test.storage_ai',
    fields: [
      { key: 'MEDIA_LIVE', label: 'Enable live AI media generation', type: 'boolean', defaultValue: false },
      {
        key: 'MEDIA_TEXT_PROVIDER',
        label: 'Text generation provider',
        type: 'select',
        defaultValue: 'bf16',
        options: [
          { label: 'BF16 (Default)', value: 'bf16' },
          { label: 'OpenRouter', value: 'openrouter' },
        ],
      },
      {
        key: 'BF16_BASE_URL',
        label: 'BF16 Base URL',
        type: 'url',
        defaultValue: 'https://api.bf16.ai',
        endpointSecretKeys: ['BF16_API_KEY'],
        showWhen: { key: 'MEDIA_TEXT_PROVIDER', equals: 'bf16' },
      },
      {
        key: 'BF16_API_KEY',
        label: 'BF16 API Key',
        type: 'secret',
        secret: true,
        showWhen: { key: 'MEDIA_TEXT_PROVIDER', equals: 'bf16' },
      },
      {
        key: 'BF16_MODEL',
        label: 'BF16 Model',
        type: 'string',
        defaultValue: 'deepseek/deepseek-v4.1-flash-uncensored',
        showWhen: { key: 'MEDIA_TEXT_PROVIDER', equals: 'bf16' },
      },
      {
        key: 'OPENROUTER_API_KEY',
        label: 'OpenRouter API Key',
        type: 'secret',
        secret: true,
        showWhen: { key: 'MEDIA_TEXT_PROVIDER', equals: 'openrouter' },
      },
      {
        key: 'OPENROUTER_MODEL',
        label: 'OpenRouter Model',
        type: 'string',
        showWhen: { key: 'MEDIA_TEXT_PROVIDER', equals: 'openrouter' },
      },
      {
        key: 'EVOLINK_BASE_URL',
        label: 'EvoLink Base URL',
        type: 'url',
        defaultValue: 'https://api.evolink.ai',
        endpointSecretKeys: ['EVOLINK_API_KEY'],
      },
      { key: 'EVOLINK_API_KEY', label: 'EvoLink API Key', type: 'secret', secret: true },
      { key: 'MEDIA_OUTPUT_HOSTS', label: 'Allowed media output hosts', type: 'string', defaultValue: 'files.evolink.ai,cdn.evolink.ai' },
    ],
  },
  {
    id: 'support_widget',
    label: 'Support & Chat Widget',
    description: 'In-app support ticketing plus allowlist-validated Crisp or Tawk.to chat widget.',
    order: 80,
    testAction: 'test.widget',
    fields: [
      { key: 'SUPPORT_TICKETS_ENABLED', label: 'Enable in-app support tickets', type: 'boolean', publicVisible: true, defaultValue: true },
      { key: 'SUPPORT_EMAIL_NOTIFY', label: 'Email users when admins reply to tickets', type: 'boolean', defaultValue: true },
      {
        key: 'SUPPORT_CHAT_PROVIDER',
        label: 'Floating chat widget provider',
        type: 'select',
        publicVisible: true,
        defaultValue: 'none',
        options: [
          { label: 'Disabled', value: 'none' },
          { label: 'Crisp', value: 'crisp' },
          { label: 'Tawk.to', value: 'tawk' },
        ],
      },
      {
        key: 'CRISP_WEBSITE_ID',
        label: 'Crisp Website ID (UUID)',
        type: 'string',
        publicVisible: true,
        placeholder: '00000000-0000-0000-0000-000000000000',
        showWhen: { key: 'SUPPORT_CHAT_PROVIDER', equals: 'crisp' },
      },
      {
        key: 'CRISP_IDENTITY_SECRET',
        label: 'Crisp Identity Verification Secret',
        description: 'Optional HMAC-SHA256 secret from Crisp Website Settings used to cryptographically verify signed-in users with verified email.',
        type: 'secret',
        secret: true,
        showWhen: { key: 'SUPPORT_CHAT_PROVIDER', equals: 'crisp' },
      },
      {
        key: 'TAWK_PROPERTY_ID',
        label: 'Tawk.to Property / Widget ID',
        type: 'string',
        publicVisible: true,
        placeholder: '64f0.../1h9abc...',
        showWhen: { key: 'SUPPORT_CHAT_PROVIDER', equals: 'tawk' },
      },
      {
        key: 'TAWK_API_KEY',
        label: 'Tawk.to JavaScript API Key (HMAC)',
        description: 'Optional Tawk.to Secure Mode secret used to sign verified user identity hashes (suppressed automatically during View-As).',
        type: 'secret',
        secret: true,
        showWhen: { key: 'SUPPORT_CHAT_PROVIDER', equals: 'tawk' },
      },
    ],
  },
  {
    id: 'ops_notify',
    label: 'Team & Webhook Alerts',
    description: 'Asynchronous Cloudflare Workers notifications via Telegram, Feishu, WeCom, Discord, or signed JSON Webhook.',
    order: 90,
    testAction: 'test.ops_notify',
    fields: [
      { key: 'OPS_NOTIFY_ENABLED', label: 'Enable Ops Notify', type: 'boolean', defaultValue: false },
      { key: 'OPS_NOTIFY_TELEGRAM_BOT_TOKEN', label: 'Telegram Bot Token', type: 'secret', secret: true },
      {
        key: 'OPS_NOTIFY_TELEGRAM_CHAT_ID',
        label: 'Telegram Chat ID',
        type: 'string',
        placeholder: '-1001234567890',
      },
      {
        key: 'OPS_NOTIFY_FEISHU_WEBHOOK_URL',
        label: 'Feishu Bot Webhook URL',
        type: 'url',
        secret: true,
        endpointSecretKeys: ['OPS_NOTIFY_FEISHU_SECRET'],
      },
      { key: 'OPS_NOTIFY_FEISHU_SECRET', label: 'Feishu Signing Secret', type: 'secret', secret: true },
      { key: 'OPS_NOTIFY_WECOM_WEBHOOK_URL', label: 'WeCom Bot Webhook URL', type: 'url', secret: true },
      {
        key: 'OPS_NOTIFY_DISCORD_WEBHOOK_URL',
        label: 'Discord Bot Webhook URL',
        description: 'Discord channel webhook URL (stored encrypted) delivering rich embed cards.',
        type: 'url',
        secret: true,
        placeholder: 'https://discord.com/api/webhooks/...',
      },
      {
        key: 'OPS_NOTIFY_WEBHOOK_URL',
        label: 'Generic JSON Webhook URL',
        type: 'url',
        endpointSecretKeys: ['OPS_NOTIFY_WEBHOOK_SECRET'],
      },
      { key: 'OPS_NOTIFY_WEBHOOK_SECRET', label: 'Generic Webhook HMAC Secret', type: 'secret', secret: true },
      { key: 'OPS_NOTIFY_ON_PAYMENT', label: 'Notify on payment settled', type: 'boolean', defaultValue: true },
      { key: 'OPS_NOTIFY_ON_REFUND', label: 'Notify on refund', type: 'boolean', defaultValue: true },
      { key: 'OPS_NOTIFY_ON_REVIEW', label: 'Notify on billing review / conflict', type: 'boolean', defaultValue: true },
      { key: 'OPS_NOTIFY_ON_TICKET', label: 'Notify on new support ticket', type: 'boolean', defaultValue: true },
      { key: 'OPS_NOTIFY_ON_APPROVAL', label: 'Notify on Admin Agent approval request', type: 'boolean', defaultValue: true },
      { key: 'OPS_NOTIFY_ON_WAITLIST', label: 'Notify on waitlist milestones', type: 'boolean', defaultValue: false },
    ],
  },
  {
    id: 'custom_kv',
    label: 'Feature Flags & Custom Config',
    description: 'Application-specific key-value pairs under the `custom.*` namespace (protected infrastructure keys are blocked).',
    order: 100,
    customRenderer: 'custom-kv',
    fields: [],
  },
]

export const ADMIN_SETTING_TEST_SPECS: readonly SettingTestSpec[] = [
  {
    id: 'test.a7s',
    groupId: 'analytics',
    title: 'Test A7s Analytics Connection',
    description: 'Calls https://a7s.ai/api/sites with your unsaved form values to verify API key, domain, and Site ID ownership.',
    fields: [],
  },
  {
    id: 'test.google_oidc',
    groupId: 'auth',
    title: 'Test Google OIDC Configuration',
    description: 'Verifies Google OIDC discovery reachability and Client ID structure without mutating auth state.',
    fields: [],
  },
  {
    id: 'test.payments',
    groupId: 'payments',
    title: 'Test Payment Gateway Credentials',
    description: 'Runs a read-only credential check against Waffo Pancake, Dodo Payments, or Stripe without creating orders.',
    fields: [
      {
        name: 'provider',
        label: 'Payment provider',
        type: 'select',
        required: true,
        defaultValue: 'waffo',
        options: [
          { label: 'Waffo Pancake', value: 'waffo' },
          { label: 'Dodo Payments', value: 'dodo' },
          { label: 'Stripe', value: 'stripe' },
        ],
      },
    ],
  },
  {
    id: 'test.mail',
    groupId: 'mail',
    title: 'Send Test Email',
    description: 'Sends one verification email using your unsaved email provider settings.',
    fields: [
      {
        name: 'to',
        label: 'Recipient email address',
        type: 'email',
        required: true,
        placeholder: 'owner@example.com',
      },
    ],
  },
  {
    id: 'test.storage_ai',
    groupId: 'storage_ai',
    title: 'Test R2 Storage or AI Provider',
    description: 'Verifies Cloudflare R2 write/read/delete cycle or pings the selected AI provider endpoint.',
    fields: [
      {
        name: 'target',
        label: 'Service to test',
        type: 'select',
        required: true,
        defaultValue: 'r2',
        options: [
          { label: 'Cloudflare R2 Bucket Binding', value: 'r2' },
          { label: 'Text LLM Provider (BF16 / OpenRouter)', value: 'ai_text' },
          { label: 'EvoLink Media API', value: 'evolink' },
        ],
      },
    ],
  },
  {
    id: 'test.widget',
    groupId: 'support_widget',
    title: 'Validate Chat Widget Identifier',
    description: 'Validates your Crisp or Tawk.to embed identifier against the strict XSS allowlist.',
    fields: [],
  },
  {
    id: 'test.ops_notify',
    groupId: 'ops_notify',
    title: 'Send Ops Notify Test Message',
    description: 'Dispatches a test alert using your unsaved notification configuration.',
    fields: [
      {
        name: 'channel',
        label: 'Notification channel',
        type: 'select',
        required: true,
        defaultValue: 'telegram',
        options: [
          { label: 'Telegram Bot', value: 'telegram' },
          { label: 'Feishu Webhook', value: 'feishu' },
          { label: 'WeCom Webhook', value: 'wecom' },
          { label: 'Discord Webhook', value: 'discord' },
          { label: 'Generic JSON Webhook', value: 'webhook' },
        ],
      },
      {
        name: 'message',
        label: 'Optional test message',
        type: 'string',
        placeholder: 'Hello from FreeStack Admin',
      },
    ],
  },
]

export const CUSTOM_KV_KEY_RE = /^custom\.[a-z][a-z0-9_.-]{1,62}$/

export function collectAllSettingFields(groups: readonly SettingGroupSchema[] = ADMIN_SETTING_GROUPS) {
  const map = new Map<string, (typeof groups)[number]['fields'][number]>()
  for (const group of groups) {
    for (const field of group.fields) {
      map.set(field.key, field)
    }
  }
  return map
}

export function resolveEffectiveSettingGroups(
  extraGroups: readonly SettingGroupSchema[] = [],
): SettingGroupSchema[] {
  const byId = new Map<string, SettingGroupSchema>()
  for (const group of [...ADMIN_SETTING_GROUPS, ...collectSettingGroups(), ...extraGroups]) {
    const existing = byId.get(group.id)
    if (!existing) {
      byId.set(group.id, { ...group, fields: [...group.fields] })
    } else {
      const seenKeys = new Set(existing.fields.map(f => f.key))
      const mergedFields = [...existing.fields]
      for (const field of group.fields) {
        if (!seenKeys.has(field.key)) {
          seenKeys.add(field.key)
          mergedFields.push(field)
        }
      }
      byId.set(group.id, { ...existing, ...group, fields: mergedFields })
    }
  }
  return [...byId.values()].sort((a, b) =>
    (a.order ?? 100) !== (b.order ?? 100) ? (a.order ?? 100) - (b.order ?? 100) : a.id.localeCompare(b.id),
  )
}

export function resolveEffectiveTestSpecs(): SettingTestSpec[] {
  const byId = new Map<string, SettingTestSpec>()
  for (const spec of [...ADMIN_SETTING_TEST_SPECS, ...collectAdminTestSpecs()]) {
    byId.set(spec.id, spec)
  }
  return [...byId.values()]
}
