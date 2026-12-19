import { useEffect, useRef, useState, type RefObject } from 'react'

interface GoogleIdentity {
  initialize(options: {
    client_id: string
    nonce: string
    auto_select: false
    callback: (result: { credential?: string }) => void
  }): void
  prompt(): void
  cancel(): void
  disableAutoSelect?(): void
  renderButton(parent: HTMLElement, options: { type: 'standard'; text: 'continue_with'; shape: 'pill' }): void
}

const identity = () => (window as Window & { google?: { accounts?: { id?: GoogleIdentity } } }).google?.accounts?.id
let loading: Promise<GoogleIdentity> | undefined

function loadIdentity() {
  const ready = identity()
  if (ready) return Promise.resolve(ready)
  if (!loading) {
    loading = new Promise<GoogleIdentity>((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://accounts.google.com/gsi/client'
      script.async = true
      script.referrerPolicy = 'strict-origin'
      const failed = () => {
        script.remove()
        loading = undefined
        reject(new Error('google_unavailable'))
      }
      script.onerror = failed
      script.onload = () => {
        const id = identity()
        if (id) resolve(id)
        else failed()
      }
      document.head.append(script)
    })
  }
  return loading
}

export function disableGoogleAutoSelect() {
  // Signing out must also work if Google is unavailable.
  try { identity()?.disableAutoSelect?.() } catch { /* The local session is already closed. */ }
}

interface Props {
  clientId: string
  prompted: RefObject<boolean>
  showButton: boolean
  busy: boolean
  retry: string
  start: (signal: AbortSignal) => Promise<{ nonce: string }>
  signIn: (form: { credential: string; nonce: string }) => Promise<boolean>
}

export function GoogleOneTap(props: Props) {
  const { clientId, prompted, showButton } = props
  const current = useRef(props)
  current.current = props
  const button = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (failed || (prompted.current && !showButton)) return
    const controller = new AbortController()
    const { signal } = controller
    const container = button.current
    let active: GoogleIdentity | undefined
    let submitted = false
    async function mount() {
      const id = await loadIdentity()
      if (signal.aborted) return
      const { nonce } = await current.current.start(signal)
      if (signal.aborted) return
      if (!nonce) throw new Error('google_unavailable')
      active = id
      id.initialize({
        client_id: clientId, nonce, auto_select: false,
        callback: ({ credential }) => {
          if (signal.aborted || submitted || current.current.busy || !credential) return
          submitted = true
          // A failed exchange consumes the challenge too. Retry with a new nonce.
          void current.current.signIn({ credential, nonce }).then(success => {
            if (!success && !signal.aborted) setFailed(true)
          })
        },
      })
      if (showButton && container) id.renderButton(container, { type: 'standard', text: 'continue_with', shape: 'pill' })
      if (!prompted.current && !current.current.busy) {
        prompted.current = true
        id.prompt()
      }
    }
    void mount().catch(() => { if (!signal.aborted) setFailed(true) })
    return () => {
      controller.abort()
      active?.cancel()
      container?.replaceChildren()
    }
  }, [clientId, prompted, showButton, failed])

  if (!showButton) return null
  if (failed) return <button type="button" disabled={props.busy} onClick={() => setFailed(false)}>{props.retry}</button>
  return <div ref={button} inert={props.busy} />
}
