export interface CommerceApiOptions {
  form?: object
  method?: 'GET' | 'POST' | 'DELETE'
  scope?: string
  session?: string
  signal?: AbortSignal
}

export class CommerceClientError extends Error {
  readonly code: string
  readonly status: number
  readonly retryAfter?: number

  constructor(code: string, status: number, retryAfter?: number) {
    super(code)
    this.code = code
    this.status = status
    this.retryAfter = retryAfter
  }
}

export async function commerceApi<T>(path: string, config: CommerceApiOptions = {}): Promise<T> {
  const method = config.method ?? (config.form ? 'POST' : 'GET')
  const response = await fetch('/api/commerce/' + path, {
    method,
    headers: {
      Accept: 'application/json',
      ...(config.form ? { 'Content-Type': 'application/json' } : {}),
      ...(config.scope ? { 'X-Account-Scope': config.scope } : {}),
      ...(config.session ? { 'X-Account-Session': config.session } : {}),
    },
    body: config.form ? JSON.stringify(config.form) : undefined,
    signal: config.signal,
    credentials: 'same-origin',
    cache: 'no-store',
  })
  const text = await response.text()
  let value: Record<string, unknown> = {}
  if (text) {
    try {
      value = JSON.parse(text) as Record<string, unknown>
    } catch {
      value = {}
    }
  }
  if (config.signal?.aborted) throw new Error('aborted')
  if (!response.ok) {
    const code = typeof value.error === 'string' ? value.error : 'commerce_error'
    const retryAfter = typeof value.retryAfter === 'number' ? value.retryAfter : undefined
    throw new CommerceClientError(code, response.status, retryAfter)
  }
  return value as T
}

export interface CommerceStatusResponse {
  status: 'local' | 'ready' | 'setup' | 'protected_demo'
  signedIn?: boolean
  canEmail?: boolean
  canGoogle?: boolean
  googleOneTapClientId?: string
  canPassword?: boolean
  canRedeem?: boolean
  turnstileSiteKey?: string
}
