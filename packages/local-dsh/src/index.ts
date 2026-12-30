/** Host half: keeps the local DSH, a second DSH that does Fishball's coding work. docs/LOCAL-DSH.md */
import type { Context } from '@deepseek-ai/cordis'
import type { HostConnectionHandle } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-settings'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { startChild } from './host/child.ts'
import { LocalDsh, type Targets } from './host/local-dsh.ts'
import { readModels } from './host/models.ts'
import { createRoutes } from './host/routes.ts'

export const name = 'fishball-local-dsh'
export const inject = ['connection', 'credentials', 'settings', 'fishballInstance']

declare module '@deepseek-ai/cordis' {
  interface Context { fishballInstance: { ui: { targets: Targets } } }
}

export function apply(ctx: Context): void {
  // kernel/host.mjs says where the script is. Without it, as in a DSH that was started by hand, there is nothing to install.
  const kernel = (globalThis as Record<symbol, unknown>)[Symbol.for('fishball-local-dsh')] as { entry: string } | undefined
  const dshHome = process.env.DSH_HOME
  if (!kernel || !dshHome) return
  const { targets } = ctx.fishballInstance.ui
  // A fishball-core that cannot wait for our process would send the token to whoever has its port. Then there is no local DSH.
  if (typeof targets.open !== 'function') return
  const log = (message: string) => console.error(`fishball-local-dsh: ${message}`)
  const local = new LocalDsh({
    dshHome,
    entry: kernel.entry,
    targets,
    secrets: {
      get: async (ref) => (await ctx.credentials.resolve(credentialRef(ref)))?.value,
      set: (ref, value) => ctx.credentials.set(credentialRef(ref), value),
      hasRecord: async (key) => (await ctx.credentials.listRecords()).some((record) => record.key === key),
    },
    models: () => readModels(ctx),
    spawn: startChild,
    log,
  })
  // DSH gives the browser's service the same name, and TypeScript sees both.
  const { fetch } = ctx.connection as unknown as HostConnectionHandle
  for (const route of createRoutes(local, log)) fetch.register(route)
  ctx.effect(() => () => local.close(), 'fishball-local-dsh: process')
  local.resume()
}
