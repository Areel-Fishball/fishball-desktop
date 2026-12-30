/** Host half: renames the served page. cordis.patch.yml does the rest of the host work. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { rebrandIndex } from './index-page.ts'

export const name = 'fishball-generic'
export const inject = ['webServer']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.webServer.tapIndex(rebrandIndex), 'fishball-generic: page name')
}
