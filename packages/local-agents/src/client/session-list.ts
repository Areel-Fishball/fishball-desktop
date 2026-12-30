/**
 * The session list: one query at a time, paged, and refreshed while the window is visible.
 *
 * The host answers before it has scanned everything, and does not say so. Refreshes therefore also go
 * through the pages already loaded, one per round, and an empty answer only counts after some time.
 */
import type { SessionsResponse, SessionSummary } from '@fishball-desktop/contract'
import { fetchSessions, type SessionQuery } from './api.ts'

const REFRESH_MS = 5_000
/** How long after opening the host may still be scanning, and how often to ask meanwhile. */
const SETTLE_MS = 8_000
const SCAN_REFRESH_MS = 1_500

export interface SessionListState {
  phase: 'loading' | 'ready' | 'error'
  sessions: readonly SessionSummary[]
  /** The query `sessions` answers; it trails the controls while a new answer loads. */
  query: SessionQuery
  busy: boolean
  /** The host has had time to scan, so an empty list is really empty. */
  settled: boolean
  more: 'none' | 'idle' | 'loading' | 'error'
}

export interface SessionNode {
  session: SessionSummary
  children: SessionNode[]
}

type ReadSessions = (query: SessionQuery & { cursor?: string | undefined }, signal: AbortSignal) => Promise<SessionsResponse>

/** Nest subagents under their parent. One whose parent is not in the list stays at the top level. */
export function toTree(sessions: readonly SessionSummary[]): SessionNode[] {
  const nodes = new Map(sessions.map((session) => [session.key, { session, children: [] as SessionNode[] }]))
  const roots: SessionNode[] = []
  for (const node of nodes.values()) {
    // Follow the parents up: a loop in bad data must not make its sessions disappear.
    let ancestor = node.session.parentKey === undefined ? undefined : nodes.get(node.session.parentKey)
    const parent = ancestor
    for (const seen = new Set<SessionNode>(); ancestor && ancestor !== node && !seen.has(ancestor);) {
      seen.add(ancestor)
      ancestor = ancestor.session.parentKey === undefined ? undefined : nodes.get(ancestor.session.parentKey)
    }
    if (parent && !ancestor) parent.children.push(node)
    else roots.push(node)
  }
  return roots
}

/** The host's order: newest first, then by key. */
const compare = (a: SessionSummary, b: SessionSummary): number => b.updatedAt - a.updatedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/**
 * Put a page in place of the rows it covers: those after `after` (undefined: from the start) and up to its
 * last row, or up to the end when it is the last page. Rows of other pages stay.
 */
export function placePage(rows: readonly SessionSummary[], page: SessionsResponse, after?: SessionSummary): SessionSummary[] {
  const fresh = new Set(page.sessions.map((session) => session.key))
  const last = page.cursor ? page.sessions.at(-1) : undefined
  const kept = rows.filter((row) => !fresh.has(row.key)
    && ((after !== undefined && compare(row, after) <= 0) || (page.cursor !== undefined && (!last || compare(row, last) > 0))))
  return [...kept, ...page.sessions].sort(compare)
}

export class SessionList {
  private state: SessionListState = { phase: 'loading', sessions: [], query: {}, busy: true, settled: false, more: 'none' }
  private readonly listeners = new Set<() => void>()
  private readonly read: ReadSessions
  private query: SessionQuery = {}
  private request = new AbortController()
  /** Where the loaded rows end. */
  private cursor: string | undefined
  /** The next loaded page to refresh. */
  private walk: { cursor: string; after: SessionSummary } | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly openedAt = performance.now()

  constructor(read: ReadSessions = fetchSessions) {
    this.read = read
  }

  readonly getSnapshot = (): SessionListState => this.state

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Show the answer to `query`. The previous rows stay until it arrives. */
  readonly search = async (query: SessionQuery): Promise<void> => {
    this.stop()
    this.query = query
    const { signal } = this.request
    this.set({ busy: true, phase: this.state.phase === 'error' ? 'loading' : this.state.phase })
    try {
      const page = await this.read(query, signal)
      if (signal.aborted) return
      this.cursor = page.cursor
      this.walk = undefined
      this.set({ phase: 'ready', sessions: page.sessions, query, busy: false, settled: this.isSettled(), more: this.moreState() })
      this.schedule()
    } catch {
      if (!signal.aborted) this.set({ phase: 'error', sessions: [], query, busy: false, more: 'none' })
    }
  }

  readonly stop = (): void => {
    this.request.abort()
    this.request = new AbortController()
    clearTimeout(this.timer)
  }

  readonly loadMore = async (): Promise<void> => {
    const { cursor } = this
    const { signal } = this.request
    if (!cursor || this.state.more === 'loading') return
    this.set({ more: 'loading' })
    try {
      const page = await this.read({ ...this.query, cursor }, signal)
      if (signal.aborted) return
      this.cursor = page.cursor === cursor ? undefined : page.cursor
      const fresh = new Set(page.sessions.map((session) => session.key))
      this.set({
        sessions: [...this.state.sessions.filter((session) => !fresh.has(session.key)), ...page.sessions].sort(compare),
        more: this.moreState(),
      })
    } catch {
      if (!signal.aborted) this.set({ more: 'error' })
    }
  }

  /** Read the first page again, and one of the other loaded pages. A failure keeps the rows: the next round tries again. */
  readonly refresh = async (): Promise<void> => {
    const { signal } = this.request
    if (this.state.more === 'loading') return
    try {
      const first = await this.read(this.query, signal)
      if (signal.aborted) return
      this.place(first)
      const end = first.sessions.at(-1)
      if (!first.cursor || !end) return
      const { cursor, after } = this.walk ?? { cursor: first.cursor, after: end }
      if (compare(this.state.sessions.at(-1)!, after) <= 0) {
        this.walk = undefined
        return
      }
      const page = await this.read({ ...this.query, cursor }, signal)
      if (signal.aborted) return
      this.place(page, after)
      const last = page.sessions.at(-1)
      this.walk = page.cursor && last ? { cursor: page.cursor, after: last } : undefined
    } catch { /* the next round */ }
  }

  private place(page: SessionsResponse, after?: SessionSummary): void {
    if (!page.cursor) this.cursor = undefined
    // The list grew past the end we knew. Paging on repeats some rows, which is harmless.
    else this.cursor ??= page.cursor
    const more = this.state.more === 'loading' || (this.state.more === 'error' && this.cursor) ? this.state.more : this.moreState()
    this.set({ sessions: placePage(this.state.sessions, page, after), settled: this.isSettled(), more })
  }

  private schedule(): void {
    const { signal } = this.request
    this.timer = setTimeout(async () => {
      if (!document.hidden) await this.refresh()
      if (!signal.aborted) this.schedule()
    }, this.isSettled() ? REFRESH_MS : SCAN_REFRESH_MS)
  }

  private isSettled(): boolean {
    return performance.now() - this.openedAt >= SETTLE_MS
  }

  private moreState(): SessionListState['more'] {
    return this.cursor ? 'idle' : 'none'
  }

  private set(change: Partial<SessionListState>): void {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }
}
