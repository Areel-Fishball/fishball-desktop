/** The frozen seam between the transcript adapters, the host routes and the viewer. */

export const AGENT_KINDS = ['claude-code', 'codex', 'dsh', 'antigravity'] as const
export type AgentKind = (typeof AGENT_KINDS)[number]

export interface SessionSummary {
  /** Opaque to clients, and `<agent>:<rest>`, so the host can find the adapter. Never a file path. */
  key: string
  agent: AgentKind
  nativeId: string
  title: string
  cwd?: string
  model?: string
  /** Epoch milliseconds, like every time in this contract. */
  createdAt?: number
  updatedAt: number
  status: 'live' | 'idle' | 'unknown'
  parentKey?: string
}

export type Block =
  | { type: 'text' | 'thinking'; text: string }
  | {
      type: 'tool'
      callId: string
      name: string
      input: unknown
      output?: string
      state: 'running' | 'ok' | 'error'
      diffs?: { path: string; unified: string }[]
    }
  | { type: 'notice'; text: string }

export interface Message {
  /** Stable across reads and follows: a repeated id replaces the earlier message. */
  id: string
  seq: number
  role: 'user' | 'assistant' | 'system'
  at?: number
  blocks: Block[]
}

export interface MessagePage {
  /** Oldest first. */
  messages: Message[]
  /** Pass back to read the page before this one; absent at the start of the session. */
  before?: string
  /** Where `follow` continues from. */
  tail: string
}

export interface Adapter {
  kind: AgentKind
  /** Folders this adapter reads. Strictly read-only. */
  roots(): string[]
  list(): AsyncIterable<SessionSummary>
  /** Throws {@link UnknownSessionError} for a key it does not have. */
  read(key: string, page: { before?: string; limit: number }): Promise<MessagePage>
  /** Upserts by message id until `signal` aborts. */
  follow(key: string, tail: string, signal: AbortSignal): AsyncIterable<Message>
}

export class UnknownSessionError extends Error {
  constructor() {
    super('unknown session')
    this.name = 'UnknownSessionError'
  }
}

export const ROUTES = {
  /** GET ?agent=&q=&cursor= -> {@link SessionsResponse} */
  sessions: '/api/local-agents/sessions',
  /** GET ?key=&before= -> {@link MessagePage} */
  messages: '/api/local-agents/messages',
  /** GET ?key=&tail= -> SSE; each event's data is one {@link Message} */
  events: '/api/local-agents/events',
} as const

export interface SessionsResponse {
  /** Most recently updated first. */
  sessions: SessionSummary[]
  cursor?: string
}

/** Body of every non-2xx answer. Carries no path and no transcript text. */
export interface ErrorResponse {
  code: 'BAD_REQUEST' | 'NOT_FOUND' | 'NOT_IMPLEMENTED' | 'INTERNAL'
}

export function agentOfKey(key: string): AgentKind | undefined {
  const prefix = key.slice(0, key.indexOf(':'))
  return AGENT_KINDS.find((kind) => kind === prefix)
}
