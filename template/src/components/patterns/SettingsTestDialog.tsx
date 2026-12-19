import { CheckCircle2, Loader2, Play, XCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { SettingTestResult } from '../../admin/settings-test'
import type { AdminTestSpec } from '../../kernel/contracts'
import { useAdminLocale } from '../../admin/ui/i18n'
import { localizeProbeText, localizeTestSpec } from '../../admin/ui/settings-zh'
import {
  buildMailPreviewHtml,
  MAIL_PREVIEW_KINDS,
  MAIL_PREVIEW_LOCALES,
  type MailPreviewKind,
  type MailPreviewLocale,
} from '../../admin/ui/mail-preview'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog'
import { Input } from '../ui/input'
import { NativeSelect } from '../ui/native-select'

export interface SettingsTestDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly spec: AdminTestSpec | null
  readonly unsavedOverrides: Record<string, string | null>
  readonly previewContext?: ReadonlyArray<{ readonly label: string; readonly value: string }>
  readonly locale?: 'en' | 'zh'
  readonly renderMailPreview?: (args: {
    kind: MailPreviewKind
    language: MailPreviewLocale
  }) => Promise<{ subject: string; html: string; engine?: string }>
  readonly onRunTest: (payload: {
    testId: string
    params: Record<string, string>
    configOverrides: Record<string, string | null>
  }) => Promise<SettingTestResult>
}

const STR = {
  en: {
    title: 'Connectivity Test',
    desc: 'Run a live server-side verification using saved settings plus any unsaved form edits.',
    snapshot: 'Effective Probe Snapshot',
    testingWith: 'Testing with unsaved overrides:',
    verified: 'Connection verified',
    failedTitle: 'Verification failed',
    failedFallback: 'Connectivity test failed',
    close: 'Close',
    testing: 'Testing…',
    run: 'Run Test',
  },
  zh: {
    title: '连通性测试',
    desc: '将使用已保存的配置与当前未保存的表单修改执行真实服务端验证。',
    snapshot: '生效探测配置快照',
    testingWith: '本次测试将附带以下未保存覆盖项：',
    verified: '连接验证通过',
    failedTitle: '验证未通过',
    failedFallback: '连通性测试请求失败',
    close: '关闭',
    testing: '测试中…',
    run: '开始测试',
  },
}

export function SettingsTestDialog({
  open,
  onOpenChange,
  spec,
  unsavedOverrides,
  previewContext = [],
  locale: localeProp,
  renderMailPreview,
  onRunTest,
}: SettingsTestDialogProps) {
  const { locale: hookLocale, t } = useAdminLocale()
  const locale = localeProp ?? hookLocale
  const words = STR[locale]
  const localizedSpec = spec ? localizeTestSpec(spec, locale) : null

  const [params, setParams] = useState<Record<string, string>>({})
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<SettingTestResult | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const runSeqRef = useRef(0)

  useEffect(() => {
    // Bump sequence on open/spec changes so late responses from an earlier run are ignored.
    runSeqRef.current += 1
    setRunning(false)
    setResult(null)
    setErrorMsg(null)
    if (!spec || !open) return
    const defaults: Record<string, string> = {}
    for (const field of spec.fields ?? []) {
      defaults[field.name] = field.defaultValue ?? ''
    }
    setParams(defaults)
  }, [spec, open])

  const showMailPreview = Boolean(spec?.id === 'test.mail' && renderMailPreview)
  const [previewKind, setPreviewKind] = useState<MailPreviewKind>('login')
  const [previewLocale, setPreviewLocale] = useState<MailPreviewLocale>(locale === 'zh' ? 'zh' : 'en')
  const [remotePreview, setRemotePreview] = useState<{ subject: string; html: string; engine?: string } | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)

  useEffect(() => {
    setPreviewLocale(locale === 'zh' ? 'zh' : 'en')
  }, [locale])

  useEffect(() => {
    if (!showMailPreview || !open || !renderMailPreview) {
      setRemotePreview(null)
      return
    }
    let cancelled = false
    setPreviewLoading(true)
    renderMailPreview({ kind: previewKind, language: previewLocale })
      .then(res => {
        if (!cancelled) setRemotePreview(res)
      })
      .catch(() => {
        if (!cancelled) setRemotePreview(null)
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [previewKind, previewLocale, renderMailPreview, showMailPreview, open])

  const overrideKeys = Object.keys(unsavedOverrides)

  async function handleRun() {
    if (!spec || running) return
    const seq = ++runSeqRef.current
    setRunning(true)
    setResult(null)
    setErrorMsg(null)
    try {
      const res = await onRunTest({
        testId: spec.id,
        params,
        configOverrides: unsavedOverrides,
      })
      if (runSeqRef.current !== seq) return
      setResult(res)
    } catch (error) {
      if (runSeqRef.current !== seq) return
      setErrorMsg(error instanceof Error ? error.message : words.failedFallback)
    } finally {
      if (runSeqRef.current === seq) setRunning(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next) {
          runSeqRef.current += 1
          setRunning(false)
          setResult(null)
          setErrorMsg(null)
        }
        onOpenChange(next)
      }}
    >
      <DialogContent closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{localizedSpec?.title ?? words.title}</DialogTitle>
          <DialogDescription>{localizedSpec?.description ?? words.desc}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {previewContext.length > 0 ? (
            <div className="rounded-[var(--radius-card)] bg-muted/45 p-3 ring-1 ring-foreground/8">
              <div className="mb-1.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                {words.snapshot}
              </div>
              <dl className="grid grid-cols-1 gap-y-1.5 text-xs sm:grid-cols-2 sm:gap-x-3">
                {previewContext.map(item => (
                  <div key={item.label} className="min-w-0 break-all">
                    <dt className="inline text-muted-foreground">{item.label}: </dt>
                    <dd className="inline font-mono text-foreground">{item.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}

          {overrideKeys.length > 0 ? (
            <div className="rounded-lg bg-warning/14 px-3 py-2 text-xs text-foreground ring-1 ring-warning/30">
              {words.testingWith}{' '}
              <span className="font-mono text-[11px]">{overrideKeys.join(', ')}</span>
            </div>
          ) : null}

          {showMailPreview ? (() => {
            const fallbackPreview = buildMailPreviewHtml({
              kind: previewKind,
              locale: previewLocale,
              origin: typeof window !== 'undefined' ? window.location.origin : 'https://app.example.com',
            })
            const activeHtml = remotePreview?.html ?? fallbackPreview.html
            const activeSubject = remotePreview?.subject ?? fallbackPreview.subject
            return (
              <div className="space-y-2 rounded-[var(--radius-card)] bg-muted/30 p-3 ring-1 ring-foreground/8">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">
                    {locale === 'zh' ? '品牌邮件模板预览（沙箱隔离）' : 'Brand Email Preview (Sandboxed)'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <NativeSelect
                      size="sm"
                      aria-label={locale === 'zh' ? '预览模板类型' : 'Preview template kind'}
                      wrapperClassName="w-32"
                      className="h-7 text-xs"
                      value={previewKind}
                      onChange={e => setPreviewKind(e.target.value as MailPreviewKind)}
                    >
                      {MAIL_PREVIEW_KINDS.map(k => (
                        <option key={k.id} value={k.id}>
                          {locale === 'zh' ? k.zh : k.en}
                        </option>
                      ))}
                    </NativeSelect>
                    <NativeSelect
                      size="sm"
                      aria-label={locale === 'zh' ? '预览语言' : 'Preview language'}
                      wrapperClassName="w-32"
                      className="h-7 text-xs"
                      value={previewLocale}
                      onChange={e => setPreviewLocale(e.target.value as MailPreviewLocale)}
                    >
                      {MAIL_PREVIEW_LOCALES.map(l => (
                        <option key={l.code} value={l.code}>
                          {l.label}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-md bg-background px-2.5 py-1 text-[11px] text-muted-foreground ring-1 ring-foreground/6">
                  <span className="truncate">
                    <strong className="text-foreground">{locale === 'zh' ? '主题：' : 'Subject: '}</strong>
                    {activeSubject}
                  </span>
                  {previewLoading ? (
                    <Loader2 className="size-3 animate-spin text-muted-foreground" aria-label="Loading" />
                  ) : null}
                </div>
                <iframe
                  title="Transactional email sandbox preview"
                  sandbox=""
                  srcDoc={activeHtml}
                  className="h-[260px] w-full rounded-lg border border-border bg-white"
                />
              </div>
            )
          })() : null}

          {(localizedSpec?.fields ?? []).map(field => {
            const fieldId = `settings-test-${field.name}`
            const value = params[field.name] ?? ''
            return (
              <div key={field.name} className="space-y-1.5">
                <label htmlFor={fieldId} className="text-xs font-medium text-foreground">
                  {field.label}
                </label>
                {field.type === 'select' && field.options ? (
                  <NativeSelect
                    id={fieldId}
                    value={value}
                    onChange={e => setParams(prev => ({ ...prev, [field.name]: e.target.value }))}
                  >
                    {field.options.map(opt => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </NativeSelect>
                ) : (
                  <Input
                    id={fieldId}
                    type={field.type === 'email' ? 'email' : 'text'}
                    value={value}
                    placeholder={field.placeholder}
                    onChange={e => setParams(prev => ({ ...prev, [field.name]: e.target.value }))}
                  />
                )}
              </div>
            )
          })}

          {errorMsg ? (
            <div role="alert" className="flex items-start gap-2.5 rounded-xl bg-destructive/10 p-3 text-xs text-destructive-ink ring-1 ring-destructive/25">
              <XCircle className="mt-0.5 size-4 shrink-0 text-destructive-ink" aria-hidden="true" />
              <span className="break-all">{errorMsg}</span>
            </div>
          ) : null}

          {result ? (
            <div
              className={
                result.ok
                  ? 'space-y-2 rounded-xl bg-success/10 p-3.5 text-xs ring-1 ring-success/30'
                  : 'space-y-2 rounded-xl bg-destructive/10 p-3.5 text-xs ring-1 ring-destructive/30'
              }
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-foreground">
                  {result.ok ? (
                    <CheckCircle2 className="size-4 text-success-ink" aria-hidden="true" />
                  ) : (
                    <XCircle className="size-4 text-destructive-ink" aria-hidden="true" />
                  )}
                  <span>{result.ok ? words.verified : words.failedTitle}</span>
                </div>
                <Badge variant="outline" className="font-mono text-[10px]">
                  {result.latencyMs} ms
                </Badge>
              </div>
              <p className="text-muted-foreground">{localizeProbeText(result.summary, locale)}</p>
              {result.details ? (
                <dl className="grid grid-cols-1 gap-x-3 gap-y-1 border-t border-border/60 pt-2 font-mono text-[11px] sm:grid-cols-2">
                  {Object.entries(result.details).map(([k, v]) => (
                    <div key={k} className="break-all">
                      <dt className="inline text-muted-foreground">{k}: </dt>
                      <dd className="inline text-foreground">{String(v ?? '—')}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {words.close}
          </Button>
          <Button type="button" onClick={() => void handleRun()} disabled={running || !spec}>
            {running ? (
              <>
                <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />
                {words.testing}
              </>
            ) : (
              <>
                <Play className="mr-1.5 size-3.5" aria-hidden="true" />
                {words.run}
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
