/** Browser half: the page Settings > Local DSH. The first-run guide is in fishball-core and uses the same routes. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { addLook } from '../../../generic/src/client/look.ts'
import { LocalDshPage } from './LocalDshPage.tsx'
import { en, NS, zh, type LocaleKey } from './locales.ts'

/** After core's Fishball page (25). */
const ORDER = 26

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'fishball-local-dsh': LocaleKey
  }
}

export const name = 'fishball-local-dsh'
export const inject = ['slots', 'locale']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'fishball-local-dsh: dictionaries')
  ctx.effect(() => addLook(document), 'fishball-local-dsh: look')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register({ name: 'settings.section', id: NS, order: ORDER, locale: NS, label: () => t('title') }, LocalDshPage))
}
