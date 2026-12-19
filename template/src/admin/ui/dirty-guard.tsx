import { useBlocker } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { ConfirmDialog } from '../../components/patterns/ConfirmDialog'
import type { AdminLocale } from './i18n'

/**
 * Route-leave and browser-refresh guard for unsaved admin forms.
 * `proceedingRef` prevents ConfirmDialog's post-confirm `onOpenChange(false)` from resetting the approved navigation.
 */
export function DirtyRouteGuard({ dirty, locale }: { readonly dirty: boolean; readonly locale: AdminLocale }) {
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  const proceedingRef = useRef(false)

  useEffect(() => {
    if (!dirty) proceedingRef.current = false
  }, [dirty])

  const blocker = useBlocker({
    shouldBlockFn: () => dirtyRef.current && !proceedingRef.current,
    withResolver: true,
    enableBeforeUnload: () => dirtyRef.current,
  })

  return (
    <ConfirmDialog
      open={blocker.status === 'blocked'}
      onOpenChange={next => {
        if (proceedingRef.current) return
        if (!next && blocker.status === 'blocked') {
          blocker.reset()
        }
      }}
      title={locale === 'zh' ? '放弃未保存的修改并离开？' : 'Discard unsaved changes and leave?'}
      description={
        locale === 'zh'
          ? '当前页面有尚未保存的更改。离开后这些修改将丢失，且无法自动恢复。'
          : 'You have unsaved changes on this page. Leaving now will discard them permanently.'
      }
      confirmLabel={locale === 'zh' ? '放弃修改并离开' : 'Discard & Leave'}
      cancelLabel={locale === 'zh' ? '继续编辑' : 'Keep editing'}
      destructive
      onConfirm={() => {
        proceedingRef.current = true
        if (blocker.status === 'blocked') blocker.proceed()
        if (typeof window !== 'undefined') {
          window.setTimeout(() => {
            proceedingRef.current = false
          }, 3000)
        }
      }}
    />
  )
}
