/** The plugin's HTTP routes: what the local DSH does, and one for each button. An answer never waits for the work. */
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import { ACTIONS, ROUTE, type Action } from '../contract.ts'
import type { LocalDsh } from './local-dsh.ts'

const HEADERS = { 'cache-control': 'no-store' }
const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: HEADERS })

export function createRoutes(local: LocalDsh, log: (message: string) => void): ConnectionFetchRoute[] {
  const acts: Record<Exclude<Action, 'open' | 'remove'>, () => Promise<void>> = {
    install: () => local.start(), start: () => local.start(), stop: () => local.stop(), restart: () => local.restart(), move: () => local.move(),
  }
  const press = async (action: Action, request: Request): Promise<Response> => {
    if (action === 'open') {
      const url = local.page()
      return url === undefined ? json({ ok: false }, 409) : json({ ok: true, url })
    }
    if (action === 'remove') {
      const body = await request.json().catch(() => undefined) as { confirmed?: unknown } | undefined
      if (body?.confirmed !== true) return json({ ok: false, code: 'confirmation-required' }, 400)
    }
    // Nobody waits for it, and a rejection without a listener would end all of Fishball.
    void (action === 'remove' ? local.remove() : acts[action]()).catch((error) => log(`${action}: ${error.message}`))
    // After the queue has begun, so that the answer already shows it.
    await new Promise((done) => setImmediate(done))
    return json({ ok: true, ...local.status() })
  }
  return [
    { path: ROUTE, methods: ['GET'], requestBody: 'buffered', fetch: async () => json(local.status()) },
    ...ACTIONS.map((action): ConnectionFetchRoute => ({ path: `${ROUTE}/${action}`, methods: ['POST'], requestBody: 'buffered', fetch: (request) => press(action, request) })),
  ]
}
