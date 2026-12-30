/** Host half of the Local Agents plugin. */
import { homedir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import { createAdapters } from './host/adapters/registry.ts'
import { SessionIndex } from './host/session-index.ts'
import { createRoutes } from './host/routes.ts'

export const name = 'fishball-local-agents'
export const inject = ['connection']

export function apply(ctx: Context): void {
  const index = new SessionIndex(createAdapters({ home: homedir() }))
  // Connection authenticates every request on /api before a route sees it.
  // DSH gives the browser's service the same name, and TypeScript sees both.
  const { fetch } = ctx.connection as unknown as HostConnectionHandle
  for (const route of createRoutes(index)) fetch.register(route)
}
