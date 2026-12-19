import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useAdminLocale } from '../../admin/ui/i18n'
import { cn } from '../../lib/cn'
import { Button } from '../ui/button'

export interface CopyButtonProps {
  readonly value: string
  readonly label?: string
  readonly size?: 'sm' | 'icon'
  readonly className?: string
  readonly onCopied?: () => void
}

export function CopyButton({ value, label, size = 'icon', className, onCopied }: CopyButtonProps) {
  const { t } = useAdminLocale()
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  async function handleCopy() {
    try {
      await navigator.clipboard?.writeText(value)
      setCopied(true)
      onCopied?.()
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Clipboard API may be unavailable in restricted frames.
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size={size}
        onClick={e => {
          e.stopPropagation()
          void handleCopy()
        }}
        aria-label={copied ? t('common.copiedToClipboard') : (label ?? `${t('common.copy')} ${value}`)}
        className={cn(
          size === 'icon' ? 'size-7 text-muted-foreground hover:text-foreground' : 'h-8 gap-1.5 text-xs',
          className,
        )}
      >
        {copied ? (
          <Check className="size-3.5 text-success-ink" aria-hidden="true" />
        ) : (
          <Copy className="size-3.5" aria-hidden="true" />
        )}
        {size !== 'icon' && label ? <span>{copied ? t('common.copied') : label}</span> : null}
      </Button>
      <span className="sr-only" aria-live="polite">
        {copied ? t('common.copiedToClipboard') : ''}
      </span>
    </>
  )
}
