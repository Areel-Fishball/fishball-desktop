/** Browser half: branding. Every change is an effect, so unloading undoes it. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { BrandMark, createBrandName } from './Brand.tsx'
import { rebrandDictionaries } from './dictionaries.ts'
import { SkipNotice } from './SkipNotice.ts'
import { rebrandTitle } from './title.ts'

/** In a slot, the lowest priority shows. DSH uses 0 and fishball-core's logo uses -1. */
const PRIORITY = { aboveCore: -2, aboveDsh: -1, fallback: 1 } as const

export const name = 'fishball-generic'
export const inject = ['slots', 'locale']

export function apply(ctx: Context): void {
  ctx.effect(() => rebrandDictionaries(ctx.locale), 'fishball-generic: dictionaries')
  ctx.effect(() => rebrandTitle(document), 'fishball-generic: page title')

  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.register({ name: 'sidebar.brand.mark', priority: PRIORITY.fallback }, BrandMark))
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark', priority: PRIORITY.fallback }, BrandMark))
  const BrandName = createBrandName({
    getSnapshot: () => ctx.slots.entries('sidebar.brand.name'),
    subscribe: (listener: () => void) => ctx.slots.subscribe('sidebar.brand.name', listener),
  })
  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.register({ name: 'sidebar.brand.name', priority: PRIORITY.aboveCore }, BrandName))

  // Same id as DSH's Preview Notice, so this one is mounted in its place.
  ctx.slots.inject('settings.onboarding', () =>
    ctx.slots.register({ name: 'settings.onboarding', id: 'welcome-notice', order: -100, priority: PRIORITY.aboveDsh }, SkipNotice))
}
