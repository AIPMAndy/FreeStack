import { useEffect, useState } from 'react'
import { Toaster as SonnerToaster, toast, type ToasterProps } from 'sonner'
import { resolveEffectiveColorScheme } from '../../theme'

export { toast }

export function Toaster({ position = 'top-center', ...props }: ToasterProps) {
  const [scheme, setScheme] = useState<'light' | 'dark'>('light')

  useEffect(() => {
    const sync = () => setScheme(resolveEffectiveColorScheme())
    sync()
    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    media?.addEventListener?.('change', sync)
    window.addEventListener('a7s:theme-changed', sync)
    return () => {
      media?.removeEventListener?.('change', sync)
      window.removeEventListener('a7s:theme-changed', sync)
    }
  }, [])

  return (
    <SonnerToaster
      theme={scheme}
      position={position}
      offset={{ top: 'calc(4.5rem + var(--top-banner-h, 0px))' }}
      mobileOffset={{ top: 'calc(4rem + var(--top-banner-h, 0px))' }}
      closeButton
      toastOptions={{
        classNames: {
          toast:
            'rounded-[var(--radius-card)] bg-popover/95 text-popover-foreground ring-1 ring-foreground/10 shadow-lg backdrop-blur-md font-sans text-sm',
          title: 'font-medium text-foreground',
          description: 'text-muted-foreground text-xs',
          actionButton: 'bg-primary text-primary-foreground rounded-[var(--radius-button)] text-xs font-medium px-2.5 py-1',
          cancelButton: 'bg-secondary text-secondary-foreground rounded-[var(--radius-button)] text-xs font-medium px-2.5 py-1',
        },
      }}
      {...props}
    />
  )
}
