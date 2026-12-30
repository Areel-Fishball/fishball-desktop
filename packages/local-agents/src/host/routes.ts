/** The plugin's HTTP routes. Errors never carry a path or transcript text. */
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import { AGENT_KINDS, ROUTES, UnknownSessionError } from '@fishball-desktop/contract'
import { BadRequestError, failure, json } from './responses.ts'
import type { SessionIndex } from './session-index.ts'
import { openEvents } from './tail.ts'

const PAGE_SIZE = 100

async function sessions(index: SessionIndex, request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams
  const wanted = query.get('agent')
  const agent = AGENT_KINDS.find((kind) => kind === wanted)
  if (wanted && !agent) return failure(400, 'BAD_REQUEST')
  return json(await index.list({ agent, q: query.get('q') ?? undefined, cursor: query.get('cursor') ?? undefined }))
}

async function messages(index: SessionIndex, request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams
  const key = query.get('key')
  if (!key) return failure(400, 'BAD_REQUEST')
  const adapter = index.adapterFor(key)
  if (!adapter) return failure(404, 'NOT_FOUND')
  return json(await adapter.read(key, { before: query.get('before') ?? undefined, limit: PAGE_SIZE }))
}

export function createRoutes(index: SessionIndex): ConnectionFetchRoute[] {
  const route = (path: string, handle: typeof sessions): ConnectionFetchRoute => ({
    path,
    methods: ['GET'],
    requestBody: 'buffered',
    async fetch(request) {
      try {
        return await handle(index, request)
      } catch (error) {
        if (error instanceof BadRequestError) return failure(400, 'BAD_REQUEST')
        return error instanceof UnknownSessionError ? failure(404, 'NOT_FOUND') : failure(500, 'INTERNAL')
      }
    },
  })
  return [route(ROUTES.sessions, sessions), route(ROUTES.messages, messages), route(ROUTES.events, openEvents)]
}
