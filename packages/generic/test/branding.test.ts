import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { rebrandDictionaries } from '../src/client/dictionaries.ts'
import { swapTitle } from '../src/client/title.ts'
import { rebrandIndex } from '../src/index-page.ts'
import { PRODUCT, UPSTREAM } from '../src/product.ts'

test('the page of the pinned DSH is renamed', () => {
  const page = readFileSync(new URL('../../../node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html', import.meta.url), 'utf8')
  const result = rebrandIndex(page)
  assert.match(result, /<title>Fishball Desktop<\/title>/)
  assert.match(result, /apple-mobile-web-app-title" content="Fishball Desktop"/)
  assert.doesNotMatch(result, /deepseek|"DSH"|manifest|favicon|apple-touch-icon/i)
  assert.equal(result.match(/rel="icon"/g)?.length, 1)
  // Scripts and styles must survive.
  assert.deepEqual(result.match(/\.\/assets\/[^"]+/g), page.match(/\.\/assets\/[^"]+/g))
})

test('only the product part of a title changes, and it changes back', () => {
  for (const chat of ['', `About ${UPSTREAM} — `, `${UPSTREAM} — `, `${PRODUCT} — `]) {
    const branded = swapTitle(chat + UPSTREAM, UPSTREAM, PRODUCT)
    assert.equal(branded, chat + PRODUCT)
    assert.equal(swapTitle(branded, PRODUCT, UPSTREAM), chat + UPSTREAM)
  }
  assert.equal(swapTitle(`Notes on ${UPSTREAM} today`, UPSTREAM, PRODUCT), `Notes on ${UPSTREAM} today`)
})

test('dictionary text is renamed until the plugin unloads', () => {
  const text: Record<string, string> = { name: `Sign in to ${UPSTREAM} as {user}`, 'message.failure.accountSignedOut': 'signed out of DeepSeek', 'hero.headline': '探索未至之境' }
  class Locale {
    lookup(_ns: string, key: string): string | undefined { return text[key] }
    register() { return () => {} }
  }
  const locale = new Locale()
  const look = (ns: string, key: string, ...chain: string[]) => (locale.lookup as (...args: unknown[]) => unknown).call(locale, ns, key, chain)
  const undo = rebrandDictionaries(locale as unknown as LocaleRuntime)
  assert.equal(look('any', 'name', 'en'), `Sign in to ${PRODUCT} as {user}`)
  assert.equal(look('any', 'missing', 'en'), undefined)
  for (const language of ['en', 'zh']) assert.doesNotMatch(String(look('chat', 'message.failure.accountSignedOut', language)), /deepseek/i)
  assert.equal(look('conversation', 'hero.headline', 'zh', 'en'), `开始使用 ${PRODUCT}`)
  undo()
  assert.equal(look('conversation', 'hero.headline', 'zh', 'en'), '探索未至之境')
  assert.equal(look('any', 'name', 'en'), text.name)
  assert.ok(!Object.hasOwn(locale, 'lookup'))
})
