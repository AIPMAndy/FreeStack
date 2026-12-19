import { AlertTriangle, Braces, Eye, EyeOff, Lock } from 'lucide-react'
import { useState } from 'react'
import type { SettingFieldSchema } from '../../kernel/contracts'
import type { AdminConfigEntry } from '../../kernel/runtime-config'
import { cn } from '../../lib/cn'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { NativeSelect } from '../ui/native-select'
import { Textarea } from '../ui/textarea'
import { localizeSettingField } from '../../admin/ui/settings-zh'

export interface SettingFieldProps {
  readonly field: SettingFieldSchema
  readonly entry?: AdminConfigEntry
  readonly draftValue?: string | null
  readonly canPersist: boolean
  readonly hasMasterSecret: boolean
  readonly ownerOnlyLocked?: boolean
  readonly requiredByEndpointKey?: string | null
  readonly locale?: 'en' | 'zh'
  readonly onChange: (key: string, value: string | null) => void
  readonly className?: string
}

const SOURCE_LABELS: Record<'en' | 'zh', Record<string, string>> = {
  en: {
    db: 'Saved',
    env: 'Runtime Env',
    default: 'Default',
    unset: 'Unset',
  },
  zh: {
    db: '已持久化',
    env: '环境变量',
    default: '默认',
    unset: '未设置',
  },
}

function tryParseJson(value: string): { ok: true } | { ok: false; message: string } {
  if (!value.trim()) return { ok: true }
  try {
    JSON.parse(value)
    return { ok: true }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Invalid JSON' }
  }
}

export function SettingField({
  field: rawField,
  entry,
  draftValue,
  canPersist,
  hasMasterSecret,
  ownerOnlyLocked = false,
  requiredByEndpointKey,
  locale = 'en',
  onChange,
  className,
}: SettingFieldProps) {
  const field = localizeSettingField(rawField, locale)
  const [revealSecret, setRevealSecret] = useState(false)
  const zh = locale === 'zh'

  const isSecret = field.type === 'secret' || field.secret === true
  const isLocked = field.readOnly === true || ownerOnlyLocked || !canPersist || (isSecret && !hasMasterSecret)
  const source = entry?.source ?? 'unset'
  const isDirty = draftValue !== undefined

  const currentValue =
    draftValue !== undefined
      ? (draftValue ?? '')
      : isSecret
        ? ''
        : (entry?.value ?? '')

  const inputId = `setting-field-${field.key}`
  const linkedSecrets = field.endpointSecretKeys ?? []
  const showEndpointReminder = isDirty && linkedSecrets.length > 0
  const needsSecretResupply = Boolean(requiredByEndpointKey && isSecret && !draftValue?.trim())
  const jsonStatus = field.type === 'json' ? tryParseJson(currentValue) : { ok: true as const }

  return (
    <div
      data-slot="setting-field"
      className={cn(
        'flex flex-col gap-2.5 rounded-[var(--radius-card)] bg-card p-4 border-[length:var(--card-border-width)] border-[var(--card-border-color)] [box-shadow:var(--card-shadow)] transition-colors',
        isDirty && 'bg-accent/18 ring-1 ring-primary-ink/40',
        needsSecretResupply && 'ring-1 ring-warning/60',
        className,
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <label htmlFor={inputId} className="block text-sm font-medium text-foreground">
            {field.label}
          </label>
          {field.description ? (
            <p className="text-xs leading-relaxed text-muted-foreground">{field.description}</p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Badge variant={source === 'db' ? 'success' : source === 'env' ? 'info' : 'secondary'} className="text-[10px]">
            {SOURCE_LABELS[locale][source] ?? source}
          </Badge>
          {isDirty ? (
            <Badge variant="warning" className="text-[10px]">
              {zh ? '未保存' : 'Unsaved'}
            </Badge>
          ) : null}
          {ownerOnlyLocked ? (
            <Badge variant="outline" className="text-[10px]">
              {zh ? '仅限站主' : 'Owner only'}
            </Badge>
          ) : null}
          {isLocked ? (
            <span
              title={
                ownerOnlyLocked
                  ? zh
                    ? '仅站点所有者（super_admin）可修改支付网关敏感项'
                    : 'Only the site owner (super_admin) can modify this payment setting'
                  : !canPersist
                    ? zh
                      ? '只读：未绑定 D1 数据库'
                      : 'Read-only: D1 database not bound'
                    : isSecret && !hasMasterSecret
                      ? zh
                        ? '请先在密钥环境变量中配置 RUNTIME_CONFIG_MASTER_KEY（≥32 字符）'
                        : 'Configure RUNTIME_CONFIG_MASTER_KEY (>=32 chars) to edit secrets'
                      : zh
                        ? '只读配置项'
                        : 'Read-only setting'
              }
              className="inline-flex items-center text-muted-foreground"
            >
              <Lock className="size-3.5" aria-label={zh ? '只读' : 'Read only'} />
            </span>
          ) : null}
        </div>
      </div>

      {field.type === 'boolean' ? (
        <div className="flex min-h-11 items-center gap-2.5 pt-0.5">
          <button
            id={inputId}
            type="button"
            role="switch"
            aria-checked={currentValue === 'true'}
            aria-label={field.label}
            disabled={isLocked}
            onClick={() => onChange(field.key, currentValue === 'true' ? 'false' : 'true')}
            className={cn(
              'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50',
              'after:absolute after:-inset-x-1 after:-inset-y-2.5 after:content-[""]',
              currentValue === 'true' ? 'bg-primary' : 'bg-foreground/20 ring-1 ring-inset ring-foreground/10',
            )}
          >
            <span
              className={cn(
                'inline-block size-4.5 rounded-full bg-white shadow-sm ring-1 ring-black/10 transition-transform duration-200 ease-out',
                currentValue === 'true' ? 'translate-x-5.5' : 'translate-x-1',
              )}
            />
          </button>
          <label htmlFor={inputId} className="cursor-pointer text-xs text-muted-foreground">
            {currentValue === 'true' ? (zh ? '已启用' : 'Enabled') : zh ? '已关闭' : 'Disabled'}
          </label>
        </div>
      ) : field.type === 'select' && field.options ? (
        <NativeSelect
          id={inputId}
          value={currentValue}
          disabled={isLocked}
          onChange={e => onChange(field.key, e.target.value)}
        >
          {field.options.map(opt => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </NativeSelect>
      ) : field.type === 'json' ? (
        <div className="space-y-2">
          <Textarea
            id={inputId}
            value={currentValue}
            disabled={isLocked}
            placeholder={field.placeholder ?? '{"products": []}'}
            rows={5}
            aria-invalid={!jsonStatus.ok}
            className="font-mono text-xs leading-relaxed"
            onChange={e => onChange(field.key, e.target.value)}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1 text-[11px]">
              {!jsonStatus.ok ? (
                <span role="alert" className="text-destructive-ink">
                  {zh ? `JSON 语法错误：${jsonStatus.message}` : `Invalid JSON: ${jsonStatus.message}`}
                </span>
              ) : (
                <span className="text-muted-foreground">{zh ? 'JSON 格式有效' : 'Valid JSON'}</span>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 text-[11px]"
              disabled={isLocked || !jsonStatus.ok}
              onClick={() => {
                try {
                  const pretty = JSON.stringify(JSON.parse(currentValue), null, 2)
                  onChange(field.key, pretty)
                } catch {
                  // Status message already surfaces parse errors.
                }
              }}
            >
              <Braces className="size-3" aria-hidden="true" />
              {zh ? '格式化 JSON' : 'Format JSON'}
            </Button>
          </div>
        </div>
      ) : isSecret ? (
        <div className="space-y-1.5">
          <div className="relative">
            <Input
              id={inputId}
              type={revealSecret ? 'text' : 'password'}
              value={currentValue}
              disabled={isLocked}
              autoComplete="off"
              data-1p-ignore="true"
              data-lpignore="true"
              placeholder={
                entry && (entry.masked || entry.value.length > 0)
                  ? zh
                    ? `已配置 (${entry.value || '••••'}) — 输入新值以替换`
                    : `Configured (${entry.value || '••••'}) — enter new value to replace`
                  : (field.placeholder ?? (zh ? '输入密钥明文…' : 'Enter secret value…'))
              }
              onChange={e => onChange(field.key, e.target.value)}
              className="pr-10 font-mono text-xs"
            />
            <button
              type="button"
              aria-label={revealSecret ? (zh ? '隐藏密钥' : 'Hide secret') : zh ? '显示密钥' : 'Show secret'}
              disabled={isLocked}
              onClick={() => setRevealSecret(v => !v)}
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1.5 text-muted-foreground hover:text-foreground"
            >
              {revealSecret ? (
                <EyeOff className="size-3.5" aria-hidden="true" />
              ) : (
                <Eye className="size-3.5" aria-hidden="true" />
              )}
            </button>
          </div>
          {!hasMasterSecret && canPersist ? (
            <p className="text-[11px] text-warning-ink">
              {zh ? '请在密钥环境变量中设置 ≥32 位 ' : 'Set '}
              <code className="font-mono">RUNTIME_CONFIG_MASTER_KEY</code>
              {zh ? ' 以加密持久化密钥。' : ' (≥ 32 chars) in secret bindings to persist encrypted keys.'}
            </p>
          ) : null}
        </div>
      ) : (
        <Input
          id={inputId}
          type={field.type === 'number' ? 'number' : field.type === 'url' ? 'url' : 'text'}
          value={currentValue}
          disabled={isLocked}
          placeholder={field.placeholder}
          onChange={e => onChange(field.key, e.target.value)}
        />
      )}

      {showEndpointReminder ? (
        <div className="flex items-start gap-2 rounded-lg bg-warning/14 px-2.5 py-2 text-[11px] text-foreground ring-1 ring-warning/35">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning-ink" aria-hidden="true" />
          <span>
            {zh
              ? `安全护栏：修改端点地址时需同步明文重填配对密钥（${linkedSecrets.join(', ')}）以防止凭据重定向外泄。`
              : `Security guard: changing this endpoint requires resupplying paired secret(s) (${linkedSecrets.join(', ')}) in plaintext.`}
          </span>
        </div>
      ) : null}

      {needsSecretResupply ? (
        <div className="flex items-start gap-2 rounded-lg bg-warning/14 px-2.5 py-2 text-[11px] text-foreground ring-1 ring-warning/35">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning-ink" aria-hidden="true" />
          <span>
            {zh
              ? `因修改了 ${requiredByEndpointKey}，请重新输入此密钥明文后再保存或测试。`
              : `Required because ${requiredByEndpointKey} was modified — re-enter this secret in plaintext before saving or testing.`}
          </span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[10px] text-muted-foreground">
        <code className="font-mono" title={zh ? '运行时配置键名' : 'Runtime config key'}>{field.key}</code>
        {entry?.corrupted ? (
          <span className="text-destructive-ink">
            {zh ? '密文损坏，请重新输入保存' : 'Stored ciphertext unreadable; re-enter to recover'}
          </span>
        ) : null}
      </div>
    </div>
  )
}
