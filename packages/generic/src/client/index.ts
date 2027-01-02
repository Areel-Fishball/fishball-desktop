/** Browser half: branding. Every change is an effect, so unloading undoes it. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { BrandMark, createBrandName } from './Brand.tsx'
import { createDeveloperOptions } from './DeveloperOptions.tsx'
import { rebrandDictionaries } from './dictionaries.ts'
import { en, NS, zh, type LocaleKey } from './locales.ts'
import { addLook } from './look.ts'
import { SkipNotice } from './SkipNotice.ts'
import { bridge, createTestVersion } from './test-version.ts'
import { rebrandTitle } from './title.ts'

/** In a slot, the lowest priority shows. DSH uses 0 and fishball-core's logo uses -1. */
const PRIORITY = { aboveCore: -2, aboveDsh: -1, fallback: 1 } as const

/** Above the version of DSH, which has 101. */
const ORDER = 100

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'fishball-developer-options': LocaleKey
  }
}

export const name = 'fishball-generic'
export const inject = ['slots', 'locale']

export function apply(ctx: Context): void {
  ctx.effect(() => rebrandDictionaries(ctx.locale), 'fishball-generic: dictionaries')
  ctx.effect(() => rebrandTitle(document), 'fishball-generic: page title')

  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.register({ name: 'sidebar.brand.mark', priority: PRIORITY.fallback }, BrandMark))
  ctx.slots.inject('conversation.hero.brand.mark', () =>
    ctx.slots.register({ name: 'conversation.hero.brand.mark', priority: PRIORITY.fallback }, BrandMark))
  ctx.effect(() => addLook(document), 'fishball-generic: look')
  const app = bridge()
  const testVersion = app && createTestVersion(app)
  if (testVersion) ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'fishball-generic: developer options')
  const BrandName = createBrandName({
    getSnapshot: () => ctx.slots.entries('sidebar.brand.name'),
    subscribe: (listener: () => void) => ctx.slots.subscribe('sidebar.brand.name', listener),
  }, testVersion && { version: testVersion, label: () => ctx.locale.bind(NS)('badge') })
  ctx.slots.inject('sidebar.brand.name', () =>
    ctx.slots.register({ name: 'sidebar.brand.name', priority: PRIORITY.aboveCore }, BrandName))

  // Same id as DSH's Preview Notice, so this one is mounted in its place.
  ctx.slots.inject('settings.onboarding', () =>
    ctx.slots.register({ name: 'settings.onboarding', id: 'welcome-notice', order: -100, priority: PRIORITY.aboveDsh }, SkipNotice))

  if (!testVersion) return
  ctx.effect(() => testVersion.start(), 'fishball-generic: test version')
  ctx.slots.inject('settings.general.group.updates.item', () =>
    ctx.slots.register({ name: 'settings.general.group.updates.item', id: NS, order: ORDER, locale: NS }, createDeveloperOptions(testVersion)))
}
