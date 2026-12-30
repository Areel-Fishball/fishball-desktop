import { ROUTES, type AgentKind, type ErrorResponse, type Message, type MessagePage, type SessionsResponse } from '@fishball-desktop/contract'

/** A failed request, by the host's error code only: it never carries transcript text. */
export class ApiError extends Error {
  readonly code: ErrorResponse['code'] | undefined

  constructor(code: ErrorResponse['code'] | undefined) {
    super('local agents request failed')
    this.code = code
  }
}

/** Relative, so the app also works below a path prefix. */
function url(route: string, query: Record<string, string | undefined>): string {
  const given = Object.entries(query).filter((entry): entry is [string, string] => Boolean(entry[1]))
  return given.length ? `${route.slice(1)}?${new URLSearchParams(given)}` : route.slice(1)
}

async function get<T>(address: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(address, { signal })
  if (response.ok) return (await response.json()) as T
  const body = (await response.json().catch(() => undefined)) as Partial<ErrorResponse> | undefined
  throw new ApiError(body?.code)
}

export interface SessionQuery {
  agent?: AgentKind | undefined
  q?: string | undefined
}

export const fetchSessions = (query: SessionQuery & { cursor?: string | undefined }, signal: AbortSignal): Promise<SessionsResponse> =>
  get(url(ROUTES.sessions, { ...query }), signal)

export const fetchMessages = (key: string, before: string | undefined, signal: AbortSignal): Promise<MessagePage> =>
  get(url(ROUTES.messages, { key, before }), signal)

export const openEvents = (key: string, tail: string): EventSource => new EventSource(url(ROUTES.events, { key, tail }))

/** @returns undefined for anything that is not a message, so one bad event cannot break the view. */
export function parseMessage(data: string): Message | undefined {
  try {
    const value = JSON.parse(data) as Partial<Message> | null
    return typeof value?.id === 'string' && Array.isArray(value.blocks) ? (value as Message) : undefined
  } catch {
    return undefined
  }
}
