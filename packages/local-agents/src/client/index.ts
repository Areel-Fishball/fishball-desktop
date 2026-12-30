/** Browser half: one sidebar entry and the main panel it opens. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { LocalAgentsIcon, LocalAgentsPanel } from './LocalAgentsPanel.tsx'
import { en, NS, zh, type LocaleKey } from './locales.ts'

const PANEL_ID = 'fishball-local-agents' as MainPanelId

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'fishball-local-agents': LocaleKey
  }
}

export const name = 'fishball-local-agents'
export const inject = ['slots', 'layout', 'locale']

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'fishball-local-agents: dictionaries')
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, LocalAgentsPanel))
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: () => t('panel') }, LocalAgentsIcon))
}
