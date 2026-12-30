/** Session listing across adapters: merged, searched, and paged newest first. */
import { agentOfKey, type Adapter, type AgentKind, type SessionsResponse, type SessionSummary } from '@fishball-desktop/contract'
import { BadRequestError } from './responses.ts'

export interface SessionQuery {
  agent?: AgentKind
  q?: string
  cursor?: string
}

const PAGE_SIZE = 100
/** Typing in the search box or loading more pages should not rescan the folders each time. */
const FRESH_MS = 1_000
/** A first scan can take several seconds, so a request does not wait for the end of it. */
const PATIENCE_MS = 1_000

/** One adapter's sessions, scanned at most once at a time. The scan goes on when a request stops waiting. */
class Listing {
  private sessions: SessionSummary[] = []
  private listedAt = -Infinity
  private startedAt = 0
  private running: Promise<void> | undefined
  private readonly adapter: Adapter
  private readonly patience: number

  constructor(adapter: Adapter, patience: number) {
    this.adapter = adapter
    this.patience = patience
  }

  /**
   * Never rejects. If the scan fails or takes too long, gives what the last complete one found, or before
   * there is one, what this one has found so far. Later requests get the rest.
   */
  async get(): Promise<SessionSummary[]> {
    if (performance.now() - this.listedAt < FRESH_MS) return this.sessions
    if (!this.running) {
      this.startedAt = performance.now()
      this.running = this.refresh().catch(() => undefined).finally(() => { this.running = undefined })
    }
    let timer: NodeJS.Timeout | undefined
    await Promise.race([this.running, new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, this.startedAt + this.patience - performance.now())) })])
    clearTimeout(timer)
    return [...this.sessions]
  }

  private async refresh(): Promise<void> {
    const found: SessionSummary[] = []
    if (this.listedAt === -Infinity) this.sessions = found
    for await (const session of this.adapter.list()) found.push(session)
    this.sessions = found
    this.listedAt = performance.now()
  }
}

type Position = Pick<SessionSummary, 'updatedAt' | 'key'>

const newestFirst = (a: Position, b: Position): number => b.updatedAt - a.updatedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

const encode = ({ updatedAt, key }: Position): string => Buffer.from(JSON.stringify([updatedAt, key])).toString('base64url')

function decode(cursor: string): Position {
  try {
    const [updatedAt, key] = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as unknown[]
    if (typeof updatedAt === 'number' && typeof key === 'string') return { updatedAt, key }
  } catch { /* not ours */ }
  throw new BadRequestError()
}

export class SessionIndex {
  private readonly adapters: readonly Adapter[]
  private readonly listings: ReadonlyMap<AgentKind, Listing>

  constructor(adapters: readonly Adapter[], { patience = PATIENCE_MS }: { patience?: number } = {}) {
    this.adapters = adapters
    this.listings = new Map(adapters.map((adapter) => [adapter.kind, new Listing(adapter, patience)]))
  }

  adapterFor(key: string): Adapter | undefined {
    const kind = agentOfKey(key)
    return this.adapters.find((adapter) => adapter.kind === kind)
  }

  async list({ agent, q, cursor }: SessionQuery): Promise<SessionsResponse> {
    const after = cursor ? decode(cursor) : undefined
    const needle = q?.trim().toLowerCase() ?? ''
    const wanted = [...this.listings].filter(([kind]) => agent === undefined || kind === agent)
    const sessions = (await Promise.all(wanted.map(([, listing]) => listing.get()))).flat()
      .filter((session) => (!after || newestFirst(after, session) < 0)
        && `${session.title}\n${session.cwd ?? ''}\n${session.nativeId}`.toLowerCase().includes(needle))
      .sort(newestFirst)
    const page = sessions.slice(0, PAGE_SIZE)
    return { sessions: page, ...(sessions.length > page.length && { cursor: encode(page.at(-1)!) }) }
  }
}
