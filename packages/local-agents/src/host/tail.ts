/** Live updates over SSE: each event's data is one message, new or changed, to upsert by id. */
import { UnknownSessionError, type ErrorResponse } from '@fishball-desktop/contract'
import { BadRequestError, failure } from './responses.ts'
import type { SessionIndex } from './session-index.ts'

/** Lets both ends notice a connection that died silently. */
const HEARTBEAT_MS = 15_000
/** How long to wait for an adapter to refuse a key or token before answering 200. */
const REFUSAL_MS = 100

export async function openEvents(index: SessionIndex, request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams
  const key = query.get('key')
  const tail = query.get('tail')
  if (!key || !tail) return failure(400, 'BAD_REQUEST')
  const adapter = index.adapterFor(key)
  if (!adapter) return failure(404, 'NOT_FOUND')

  const stop = new AbortController()
  const messages = adapter.follow(key, tail, stop.signal)[Symbol.asyncIterator]()
  let next: ReturnType<typeof messages.next> | undefined = messages.next()
  // Handled again by `pull`; this only keeps a late refusal from counting as unhandled.
  next.catch(() => undefined)
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([next, new Promise((resolve) => { timer = setTimeout(resolve, REFUSAL_MS) })])
  } finally {
    clearTimeout(timer)
  }

  const encoder = new TextEncoder()
  let heartbeat: NodeJS.Timeout | undefined
  let close: () => void = () => undefined
  const finish = () => {
    clearInterval(heartbeat)
    request.signal.removeEventListener('abort', finish)
    if (stop.signal.aborted) return
    stop.abort()
    // Runs the adapter's cleanup, even if it is between two messages.
    void Promise.resolve(messages.return?.()).catch(() => undefined)
    close()
  }

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => controller.enqueue(encoder.encode(text))
      close = () => { try { controller.close() } catch { /* cancelled by the reader */ } }
      // The headers only leave with the first byte.
      send(': connected\n\n')
      heartbeat = setInterval(() => { if ((controller.desiredSize ?? 0) > 0) send(': ping\n\n') }, HEARTBEAT_MS)
      if (request.signal.aborted) finish()
      else request.signal.addEventListener('abort', finish)
    },
    async pull(controller) {
      try {
        const { done, value } = await (next ?? messages.next())
        next = undefined
        if (stop.signal.aborted) return
        if (done) finish()
        else controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`))
      } catch (error) {
        if (stop.signal.aborted) return
        const code: ErrorResponse['code'] = error instanceof UnknownSessionError ? 'NOT_FOUND' : 'INTERNAL'
        controller.enqueue(encoder.encode(`event: failure\ndata: ${JSON.stringify({ code } satisfies ErrorResponse)}\n\n`))
        finish()
      }
    },
    cancel: finish,
  }, { highWaterMark: 2 })

  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } })
}
