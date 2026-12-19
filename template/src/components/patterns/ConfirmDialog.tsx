import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useAdminLocale } from '../../admin/ui/i18n'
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
import { Textarea } from '../ui/textarea'

export interface ConfirmDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly title: string
  readonly description?: string
  readonly confirmLabel?: string
  readonly cancelLabel?: string
  readonly destructive?: boolean
  readonly confirmPhrase?: string
  readonly requireReason?: boolean
  readonly reasonPlaceholder?: string
  readonly busy?: boolean
  readonly confirmDisabled?: boolean
  readonly children?: ReactNode
  readonly onConfirm: (payload: { reason: string }) => void | Promise<void>
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive = false,
  confirmPhrase,
  requireReason = false,
  reasonPlaceholder: reasonPlaceholderProp,
  busy = false,
  confirmDisabled = false,
  children,
  onConfirm,
}: ConfirmDialogProps) {
  const { locale, t } = useAdminLocale()
  const [typedPhrase, setTypedPhrase] = useState('')
  const [reason, setReason] = useState('')
  const [submitting, setSubmitting] = useState(false)

  // Reset inputs on each fresh open transition, never during an in-flight request.
  useEffect(() => {
    if (open) {
      setTypedPhrase('')
      setReason('')
      setSubmitting(false)
    }
  }, [open])

  const phraseOk = !confirmPhrase || typedPhrase.trim() === confirmPhrase
  const reasonOk = !requireReason || reason.trim().length >= 2
  const isBusy = busy || submitting
  const canSubmit = phraseOk && reasonOk && !isBusy && !confirmDisabled

  function handleOpenChange(next: boolean) {
    if (!next) {
      if (isBusy) return
      setTypedPhrase('')
      setReason('')
    }
    onOpenChange(next)
  }

  async function handleSubmit() {
    if (!canSubmit) return
    setSubmitting(true)
    try {
      await Promise.resolve(onConfirm({ reason: reason.trim() }))
      setTypedPhrase('')
      setReason('')
      setSubmitting(false)
      onOpenChange(false)
    } catch {
      // Keep dialog open and preserve inputs so the operator can retry after fixing the error.
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent closeLabel={t('common.close')}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>

        <form
          className="space-y-4"
          onSubmit={event => {
            event.preventDefault()
            void handleSubmit()
          }}
        >
          <div className="space-y-3">
            {children}
            {requireReason ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground" htmlFor="confirm-dialog-reason">
                  {t('common.auditReason')}
                </label>
                <Textarea
                  id="confirm-dialog-reason"
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  placeholder={reasonPlaceholderProp ?? t('common.reasonPlaceholder')}
                  rows={3}
                  maxLength={200}
                  disabled={isBusy}
                />
              </div>
            ) : null}

            {confirmPhrase ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground" htmlFor="confirm-dialog-phrase">
                  {locale === 'zh' ? (
                    <>
                      请输入 <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{confirmPhrase}</code>{' '}
                      {t('common.typeToConfirm')}
                    </>
                  ) : (
                    <>
                      Type <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{confirmPhrase}</code> to confirm
                    </>
                  )}
                </label>
                <Input
                  id="confirm-dialog-phrase"
                  value={typedPhrase}
                  onChange={e => setTypedPhrase(e.target.value)}
                  placeholder={confirmPhrase}
                  autoComplete="off"
                  disabled={isBusy}
                />
              </div>
            ) : null}
          </div>

          <DialogFooter className="pt-0">
            <Button type="button" variant="outline" onClick={() => handleOpenChange(false)} disabled={isBusy}>
              {cancelLabel ?? t('common.cancel')}
            </Button>
            <Button
              type="submit"
              variant={destructive ? 'destructive' : 'default'}
              disabled={!canSubmit}
            >
              {isBusy ? t('common.processing') : (confirmLabel ?? t('common.confirm'))}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export interface UseConfirmOptions {
  readonly title: string
  readonly description?: string
  readonly confirmLabel?: string
  readonly cancelLabel?: string
  readonly destructive?: boolean
  readonly confirmPhrase?: string
  readonly requireReason?: boolean
  readonly reasonPlaceholder?: string
}

export function useConfirm() {
  const { t } = useAdminLocale()
  const [state, setState] = useState<{
    options: UseConfirmOptions
    resolve: (result: { confirmed: boolean; reason: string }) => void
  } | null>(null)

  const confirm = useCallback((options: UseConfirmOptions) => {
    return new Promise<{ confirmed: boolean; reason: string }>(resolve => {
      setState({ options, resolve })
    })
  }, [])

  const dialog = state ? (
    <ConfirmDialog
      open={true}
      onOpenChange={open => {
        if (!open) {
          state.resolve({ confirmed: false, reason: '' })
          setState(null)
        }
      }}
      title={state.options.title}
      description={state.options.description}
      confirmLabel={state.options.confirmLabel ?? t('common.confirm')}
      cancelLabel={state.options.cancelLabel ?? t('common.cancel')}
      destructive={state.options.destructive}
      confirmPhrase={state.options.confirmPhrase}
      requireReason={state.options.requireReason}
      reasonPlaceholder={state.options.reasonPlaceholder}
      onConfirm={({ reason }) => {
        state.resolve({ confirmed: true, reason })
        setState(null)
      }}
    />
  ) : null

  return { confirm, confirmDialog: dialog }
}
