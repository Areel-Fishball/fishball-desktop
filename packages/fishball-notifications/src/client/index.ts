/** Browser half: follows fishball-core's one page stream and shows a notification for each new card. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { noticeOf } from './cards.ts'
import { createDelivery } from './deliver.ts'
import { createOpener } from './open.ts'
import { createTracker, type Memory } from './tracker.ts'

/** fishball-ui's browser service: topics of the connection it already holds. */
interface PageStream {
  subscribe(topic: string, member: { frame(value: unknown): void; health(word: string): void }): () => void
}

const STREAM = 'fishballPageStream'
const MEMORY_KEY = 'fishball-notifications:reload'
/** A reload is over well within this. Anything older is not about this page. */
const MEMORY_MS = 60_000

export const name = 'fishball-notifications'
export const inject = [STREAM, 'locale']

/** Only a page that goes away writes this, so switching the plugin off and on starts afresh. */
function takeMemory(): Memory | undefined {
  try {
    const stored = sessionStorage.getItem(MEMORY_KEY)
    sessionStorage.removeItem(MEMORY_KEY)
    const { at, memory } = JSON.parse(stored ?? '{}') as { at?: number; memory?: Memory }
    return at !== undefined && Date.now() - at < MEMORY_MS && Array.isArray(memory?.known) ? memory : undefined
  } catch { return undefined }
}

export function apply(ctx: Context): void {
  ctx.effect(() => {
    const tracker = createTracker((card, project) => delivery.show(noticeOf(card, project, ctx.locale.getLocale().active)), takeMemory())
    const opener = createOpener(ctx, tracker)
    const delivery = createDelivery((target) => { void opener.open(target) })
    const stream = ctx.get(STREAM as never) as unknown as PageStream
    const health = () => {}
    const leave = [
      stream.subscribe('asks', { frame: tracker.asks, health }),
      stream.subscribe('fishball-taskboard', { frame: tracker.board, health }),
    ]
    const remember = () => {
      try { sessionStorage.setItem(MEMORY_KEY, JSON.stringify({ at: Date.now(), memory: tracker.memory() })) } catch { /* the next page starts afresh */ }
    }
    window.addEventListener('pagehide', remember)
    return () => {
      window.removeEventListener('pagehide', remember)
      for (const stop of leave) stop()
      tracker.dispose()
      opener.dispose()
      delivery.dispose()
    }
  }, 'fishball-notifications')
}
