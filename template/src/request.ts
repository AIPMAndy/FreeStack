export const jsonHeaders = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }

class RequestBodyLimitExceeded extends Error {
  readonly code = 'body_too_large'
  constructor() {
    super('Request body exceeded the allowed byte limit.')
    this.name = 'RequestBodyLimitExceeded'
  }
}

export function isRequestBodyLimitError(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current; depth += 1) {
    if (current instanceof RequestBodyLimitExceeded) return true
    if (typeof current === 'object' && (current as { code?: unknown }).code === 'body_too_large' && (current as Error).name === 'RequestBodyLimitExceeded') {
      return true
    }
    current = (current as { cause?: unknown }).cause
  }
  return false
}

export function bodyTooLargeResponse(error = 'body_too_large'): Response {
  return Response.json({ error }, { status: 413, headers: jsonHeaders })
}

export function withRequestBodyLimit(
  request: Request,
  maxBytes: number,
  handler: (boundedRequest: Request) => Promise<Response>,
): Promise<Response>
export function withRequestBodyLimit<T>(
  request: Request,
  maxBytes: number,
  handler: (boundedRequest: Request) => Promise<T>,
): Promise<T | Response>
/**
 * Enforces a streaming request body byte limit without buffering the whole body:
 * 1. Rejects oversized `Content-Length` headers immediately with HTTP 413.
 * 2. Wraps `request.body` in a `highWaterMark: 0` pull stream that counts bytes as
 *    the downstream consumer (including `formData()`) reads them, cancelling the
 *    underlying reader immediately once `maxBytes` is exceeded and returning HTTP 413.
 */
export async function withRequestBodyLimit<T>(
  request: Request,
  maxBytes: number,
  handler: (boundedRequest: Request) => Promise<T>,
): Promise<T | Response> {
  const limit = Number.isFinite(maxBytes) && maxBytes >= 0 ? Math.floor(maxBytes) : 0
  const contentLength = request.headers.get('content-length')
  if (contentLength !== null) {
    const declared = Number(contentLength)
    if (Number.isFinite(declared) && declared > limit) {
      return bodyTooLargeResponse()
    }
  }
  if (!request.body) return handler(request)

  const reader = request.body.getReader()
  let total = 0
  let upstreamReleased = false
  let limitExceeded = false
  let streamDone = false
  let cancelPromise: Promise<void> | null = null

  const releaseUpstream = () => {
    if (upstreamReleased) return
    upstreamReleased = true
    try {
      reader.releaseLock()
    } catch {
      // Lock already released.
    }
  }
  const cancelUpstream = (reason?: unknown) => {
    if (upstreamReleased) return Promise.resolve()
    if (cancelPromise) return cancelPromise
    cancelPromise = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const pending = Promise.resolve().then(() => reader.cancel(reason)).catch(() => {})
        await Promise.race([
          pending,
          new Promise<void>(resolve => {
            timer = setTimeout(resolve, 50)
          }),
        ])
      } catch {
        // Upstream already closed or errored.
      } finally {
        if (timer !== undefined) clearTimeout(timer)
        releaseUpstream()
      }
    })()
    return cancelPromise
  }

  const boundedStream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (streamDone) return
        try {
          const { done, value } = await reader.read()
          if (streamDone) return
          if (done) {
            streamDone = true
            releaseUpstream()
            controller.close()
            return
          }
          if (value && value.byteLength > 0) {
            total += value.byteLength
            if (total > limit) {
              limitExceeded = true
              streamDone = true
              try {
                controller.error(new RequestBodyLimitExceeded())
              } catch {
                // Controller already closed or errored.
              }
              return
            }
            controller.enqueue(value)
          }
        } catch (error) {
          if (streamDone) return
          streamDone = true
          releaseUpstream()
          try {
            controller.error(error)
          } catch {
            // Controller already closed or errored.
          }
        }
      },
      async cancel(reason) {
        streamDone = true
        await cancelUpstream(reason)
      },
    },
    { highWaterMark: 0 },
  )

  const headers = new Headers(request.headers)
  headers.delete('content-length')
  const init: RequestInit & { duplex: 'half' } = {
    method: request.method,
    headers,
    body: boundedStream,
    signal: request.signal,
    duplex: 'half',
  }
  const boundedRequest = new Request(request.url, init)
  try {
    const result = await handler(boundedRequest)
    if (limitExceeded) {
      await Promise.resolve()
      await cancelUpstream('body_too_large')
      return bodyTooLargeResponse()
    }
    return result
  } catch (error) {
    if (limitExceeded) {
      await Promise.resolve()
      await cancelUpstream('body_too_large')
      return bodyTooLargeResponse()
    }
    await cancelUpstream(error)
    if (isRequestBodyLimitError(error)) return bodyTooLargeResponse()
    throw error
  }
}

export function json(value: unknown, status = 200, headers?: HeadersInit) {
  return Response.json(value, { status, headers: { ...jsonHeaders, ...headers } })
}

export async function readJson(request: Request) {
  if (!request.headers.get('content-type')?.startsWith('application/json') || !request.body) return null
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > 8192) {
        await reader.cancel()
        return null
      }
      text += decoder.decode(value, { stream: true })
    }
    const data: unknown = JSON.parse(text + decoder.decode())
    return data && typeof data === 'object' ? data as Record<string, unknown> : null
  } catch { return null }
  finally { reader.releaseLock() }
}
