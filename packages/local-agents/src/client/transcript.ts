/** The open session's messages: first page, older pages and live updates. One instance per opened session. */
import type { Message, MessagePage } from '@fishball-desktop/contract'
import { ApiError, fetchMessages, openEvents, parseMessage } from './api.ts'

const FLUSH_MS = 50
const RETRY_MIN_MS = 1_000
const RETRY_MAX_MS = 30_000
/** EventSource.CLOSED; the constant does not exist where the tests run. */
const CLOSED = 2

export interface TranscriptState {
  phase: 'loading' | 'ready' | 'missing' | 'error'
  /** One with no blocks was removed from the session: do not show it, unless a later update fills it again. */
  messages: readonly Message[]
  /** The last change added messages at the start, so the view must keep its place from the end. */
  prepended: boolean
  /** `none`: the start of the session is loaded. */
  older: 'none' | 'idle' | 'loading' | 'error'
  /** `failed`: the host gave up on this session's updates, and the user may try again. */
  connection: 'connecting' | 'live' | 'retrying' | 'failed'
}

export interface TranscriptApi {
  read(key: string, before: string | undefined, signal: AbortSignal): Promise<MessagePage>
  events(key: string, tail: string): EventSource
}

const HTTP: TranscriptApi = { read: fetchMessages, events: openEvents }

/** Merge by id, then order by `seq`: an update can move its message, so new places are not always at the end. */
export function upsert(current: readonly Message[], updates: readonly Message[]): Message[] {
  const messages = new Map(current.map((message) => [message.id, message]))
  for (const update of updates) messages.set(update.id, update)
  return [...messages.values()].sort((a, b) => a.seq - b.seq)
}

/**
 * Add an older page. It can repeat a message that starts before the page we hold: the copy that starts
 * earlier is the whole one. Otherwise ours may have live updates, so it stays.
 */
export function addOlder(current: readonly Message[], page: readonly Message[]): Message[] {
  const held = new Map(current.map((message) => [message.id, message.seq]))
  return upsert(current, page.filter((message) => message.seq < (held.get(message.id) ?? Infinity)))
}

export class Transcript {
  private state: TranscriptState = { phase: 'loading', messages: [], prepended: false, older: 'none', connection: 'connecting' }
  private readonly listeners = new Set<() => void>()
  private readonly key: string
  private readonly api: TranscriptApi
  private request = new AbortController()
  private source: EventSource | undefined
  private before: string | undefined
  private queue: Message[] = []
  private flushTimer: ReturnType<typeof setTimeout> | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private retryMs = RETRY_MIN_MS
  /** Set by a reload until an older page loads, so that a page the host always refuses cannot cause a loop. */
  private reloaded = false

  constructor(key: string, api: TranscriptApi = HTTP) {
    this.key = key
    this.api = api
  }

  readonly getSnapshot = (): TranscriptState => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Load the newest page, then follow. Also the retry after an error. */
  readonly start = (): void => {
    this.stop()
    this.before = undefined
    this.set({ phase: 'loading', messages: [], prepended: false, older: 'none', connection: 'connecting' })
    void this.sync(this.request.signal)
  }

  /** Follow again after `failed`, keeping what is shown. */
  readonly resume = (): void => {
    this.stop()
    this.set({ connection: 'connecting', older: this.olderState() })
    void this.sync(this.request.signal)
  }

  /** Close the stream and drop every answer still under way. */
  readonly stop = (): void => {
    this.request.abort()
    this.request = new AbortController()
    this.source?.close()
    this.source = undefined
    clearTimeout(this.flushTimer)
    clearTimeout(this.retryTimer)
    this.flushTimer = undefined
    this.queue = []
  }

  readonly loadOlder = async (): Promise<void> => {
    const { before } = this
    if (before === undefined || this.state.older === 'loading') return
    const { signal } = this.request
    this.set({ older: 'loading' })
    try {
      const page = await this.api.read(this.key, before, signal)
      // A resync may have replaced the list, and its cursor, while this page was loading.
      if (signal.aborted || this.before !== before) return
      this.before = page.before === before ? undefined : page.before
      this.reloaded = false
      this.set({ messages: addOlder(this.state.messages, page.messages), prepended: true, older: this.olderState() })
    } catch (error) {
      if (signal.aborted || this.before !== before) return
      if (error instanceof ApiError && error.code === 'BAD_REQUEST' && !this.reloaded) {
        // The transcript was rewritten: messages we show may no longer exist, and nothing says which.
        this.reloaded = true
        this.start()
      } else this.set({ older: 'error' })
    }
  }

  private olderState(): TranscriptState['older'] {
    return this.before === undefined ? 'none' : 'idle'
  }

  /** Read the newest page and open the stream from its tail. */
  private async sync(signal: AbortSignal): Promise<void> {
    try {
      const page = await this.api.read(this.key, undefined, signal)
      if (signal.aborted) return
      const known = new Set(this.state.messages.map((message) => message.id))
      if (page.messages.some((message) => known.has(message.id))) {
        this.set({ messages: upsert(this.state.messages, page.messages), prepended: false })
      } else {
        // First load, or so much changed while disconnected that merging would hide a gap.
        this.before = page.before
        this.set({ messages: page.messages, prepended: false, older: this.olderState() })
      }
      this.set({ phase: 'ready' })
      this.follow(page.tail, signal)
    } catch (error) {
      if (signal.aborted) return
      if (this.state.phase === 'ready') this.retryLater(signal)
      else this.set({ phase: error instanceof ApiError && error.code === 'NOT_FOUND' ? 'missing' : 'error' })
    }
  }

  private follow(tail: string, signal: AbortSignal): void {
    const source = this.api.events(this.key, tail)
    this.source = source
    source.onopen = () => {
      this.retryMs = RETRY_MIN_MS
      this.set({ connection: 'live' })
    }
    source.onmessage = (event: MessageEvent<string>) => {
      const message = parseMessage(event.data)
      if (!message) return
      this.queue.push(message)
      // Replays arrive in bursts: draw them together.
      this.flushTimer ??= setTimeout(this.flush, FLUSH_MS)
    }
    source.addEventListener('failure', () => {
      // The host ends the stream after this. Reconnecting by ourselves would only fail again.
      source.close()
      this.set({ connection: 'failed' })
    })
    source.onerror = () => {
      // After a dropped connection the browser reconnects by itself and the host replays from `tail`.
      // After an HTTP error it gives up, so we start again from a fresh page.
      if (source.readyState === CLOSED) this.retryLater(signal)
      else this.set({ connection: 'retrying' })
    }
  }

  private readonly flush = (): void => {
    this.flushTimer = undefined
    const updates = this.queue
    this.queue = []
    this.set({ messages: upsert(this.state.messages, updates), prepended: false })
  }

  private retryLater(signal: AbortSignal): void {
    this.source?.close()
    this.source = undefined
    this.set({ connection: 'retrying' })
    this.retryTimer = setTimeout(() => void this.sync(signal), this.retryMs)
    this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS)
  }

  private set(change: Partial<TranscriptState>): void {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }
}
