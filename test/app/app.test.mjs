/**
 * The packaged app: branding, the viewer, hostile content and links, in its own window. Needs `npm run package:mac`.
 * It files no Fishball card, so macOS is never asked about notifications.
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { chromium } from 'playwright-core'
import { startApp } from '../../packages/fishball-notifications/test/real-app.mjs'
import { button, skipGuide, startRecordingProxy, tag } from '../../packages/generic/test/browser/harness.mjs'
import { MockRoutes } from '../../packages/local-agents/test/browser/harness.mjs'
import { addHostileSession, readHostileSession } from '../../packages/local-agents/test/browser/hostile.mjs'
import { readEveryAgent, viewerOf } from '../viewer.mjs'

const PRODUCT = 'Fishball Desktop'
const UPSTREAM = 'DeepSeek Harness'
/** Fishball's own, whatever the product is called. */
const TAG = 'DSH'
const LOCAL = '127.0.0.1,localhost'
/** Set to a folder to keep screenshots for a visual check. */
const { SCREENSHOTS } = process.env
if (SCREENSHOTS) mkdirSync(SCREENSHOTS, { recursive: true })

/** Starts the app with every outside name leading to a server that counts connections, and DSH behind a proxy. */
async function openApp(t, options) {
  let connections = 0
  const sink = createServer((socket) => { connections++; socket.on('error', () => {}); socket.destroy() })
  await new Promise((done) => sink.listen(0, '127.0.0.1', done))
  const proxy = await startRecordingProxy()
  const app = await startApp({
    firstRun: true,
    args: [`--host-resolver-rules=MAP * 127.0.0.1:${sink.address().port}, EXCLUDE 127.0.0.1`, '--disable-backgrounding-occluded-windows'],
    // With this key, DSH's own DeepSeek provider would call api.deepseek.com on start.
    env: { DEEPSEEK_API_KEY: 'synthetic-key', HTTP_PROXY: proxy.url, HTTPS_PROXY: proxy.url, NO_PROXY: LOCAL },
    ...options,
  })
  let browser
  t.after(async () => {
    await browser?.close().catch(() => {})
    await app.stop()
    await proxy.close()
    sink.close()
  })
  await app.connect()
  const port = readFileSync(join(app.paths.userData, 'DevToolsActivePort'), 'utf8').split('\n')[0]
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  const context = browser.contexts()[0]
  const page = context.pages().find((item) => item.url().startsWith('http://127.0.0.1:'))
  page.setDefaultTimeout(20_000)
  const { origin } = new URL(page.url())
  const outside = []
  const errors = []
  context.on('request', (request) => {
    const url = new URL(request.url())
    if (url.origin !== origin && !['data:', 'blob:'].includes(url.protocol)) outside.push(url.origin)
  })
  page.on('pageerror', (error) => errors.push(error.message))
  await page.locator('[data-composer-input]').first().waitFor({ timeout: 60_000 })
  await page.locator('[data-fishball-guide-phase=open]').waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(), /deepseek/i, 'the guide does not name DeepSeek')
  await skipGuide(page)
  await page.locator('[data-fishball-guide-phase]').waitFor({ state: 'detached' })
  return {
    app, context, page, origin, outside, errors, dshHosts: proxy.hosts, connections: () => connections,
    resize: (width, height) => app.inMain(`electron.BrowserWindow.getAllWindows()[0].setContentSize(${width}, ${height})`),
    shot: async (name) => { if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, `app-${name}.png`) }) },
  }
}

/** The label under the logo and every other text, in each layout and colour scheme. */
async function checkBranding({ page, resize, shot }, language) {
  // From the first frame on: a page that has just been loaded has not been watched yet.
  await page.addInitScript(() => {
    globalThis.__upstream = 0
    const look = () => { if (/deepseek/i.test(`${document.title}\n${document.body?.innerText ?? ''}`)) globalThis.__upstream++; requestAnimationFrame(look) }
    look()
  })
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    await resize(1280, 840)
    await page.reload()
    await page.locator('[data-composer-input]').first().waitFor()
    await page.waitForFunction((name) => document.title.endsWith(name), PRODUCT)
    await tag(page).waitFor()
    assert.equal(await tag(page).innerText(), TAG)
    await shot(`${language}-${colorScheme}-wide`)
    assert.equal(await page.getByRole('dialog').count(), 0, 'no sign-in or notice')
    await page.locator('[data-sidebar-toggle]').click()
    await tag(page).waitFor({ state: 'hidden' })
    await page.waitForTimeout(400)
    await shot(`${language}-${colorScheme}-rail`)
    await page.locator('[data-sidebar-toggle]').click()
    await tag(page).waitFor()
    await resize(720, 560)
    await page.locator('[data-sidebar-opener]').click()
    await tag(page).waitFor()
    await page.waitForTimeout(400)
    await shot(`${language}-${colorScheme}-drawer`)
    assert.equal(await tag(page).innerText(), TAG)
    assert.equal(await page.evaluate(() => globalThis.__upstream), 0, 'DeepSeek is not named in any frame')
  }
  await resize(1280, 840)
  await page.reload()
  await tag(page).waitFor()
}

describe('the packaged app', { concurrency: 2 }, () => {
  test('first run in English: no DeepSeek name, sign-in or traffic; the plugin switches off and on', async (t) => {
    const opened = await openApp(t)
    const { page, dshHosts, outside, errors, connections } = opened
    await checkBranding(opened, 'en')
    await page.locator('[data-fishball-guide-prompt]').waitFor()
    assert.deepEqual(dshHosts, [], 'DSH contacted nobody')
    assert.deepEqual(outside, [], 'the page contacted nobody')
    assert.equal(connections(), 0)

    await button(page, 'Plugins').click()
    await page.getByText('fishball-generic', { exact: true }).first().click()
    const enabled = page.getByRole('switch', { name: 'Enable fishball-generic' })
    await enabled.click()
    await page.waitForFunction((name) => document.title.endsWith(name), UPSTREAM)
    // Also shows that the proxy would have seen DeepSeek above.
    for (const end = Date.now() + 15_000; !dshHosts.includes('api.deepseek.com') && Date.now() < end;) await page.waitForTimeout(200)
    assert.ok(dshHosts.includes('api.deepseek.com'), 'DeepSeek is back')
    await enabled.click()
    await page.waitForFunction((name) => document.title.endsWith(name), PRODUCT)
    await readEveryAgent(page)
    assert.deepEqual(errors, [])
  })

  test('first run in Chinese: no DeepSeek name, sign-in or traffic', async (t) => {
    const opened = await openApp(t, { language: 'zh-CN' })
    await checkBranding(opened, 'zh')
    await opened.page.locator('[data-fishball-guide-prompt]').waitFor()
    assert.deepEqual([opened.dshHosts, opened.outside, opened.connections()], [[], [], 0])
  })

  test('the viewer: every agent, hostile content, remote images and links', async (t) => {
    const opened = await openApp(t)
    const { app, context, page, origin, outside, errors, connections, shot } = opened
    await readEveryAgent(page)
    await shot('viewer')

    // The real files stay out of this part: the page's three calls go to a mock.
    const routes = await new MockRoutes().start()
    t.after(() => routes.stop())
    addHostileSession(routes)
    await context.route(`${origin}/api/local-agents/**`, (route) => {
      const url = new URL(route.request().url())
      return route.continue({ url: `http://127.0.0.1:${routes.port}${url.pathname}${url.search}` })
    })
    await page.reload()
    await page.locator('[data-composer-input]').first().waitFor()
    await button(page, 'Local Agents').click()
    const panel = viewerOf(page)
    outside.length = 0
    await readHostileSession({ page, panel, routes, shot })
    assert.deepEqual(outside, [], 'the page asked for nothing outside')
    assert.equal(connections(), 0, 'nothing reached the network')

    // Links: the system browser gets web links, once for each click. Its last step is replaced here.
    await app.inMain('globalThis.opened = []; electron.shell.openExternal = async (url) => { opened.push(url) }')
    const links = () => app.inMain('return globalThis.opened')
    await panel.getByRole('link', { name: 'app' }).first().click()
    await page.waitForTimeout(300)
    assert.deepEqual(await links(), [], 'an app link does nothing')
    await panel.getByRole('link', { name: 'web', exact: true }).first().click()
    await page.waitForTimeout(500)
    assert.deepEqual(await links(), ['https://evil.test/click'])
    await page.evaluate(() => { window.open('https://evil.test/scripted'); location.href = 'https://evil.test/moved' })
    await page.waitForTimeout(500)
    assert.deepEqual(await links(), ['https://evil.test/click'], 'a script opens nothing')
    assert.equal(await app.inMain('return electron.BrowserWindow.getAllWindows().length'), 1)
    assert.equal(new URL(page.url()).origin, origin)
    assert.equal(connections(), 0)

    // The counter works: a request from the page would have been seen.
    await page.evaluate(() => fetch('https://control.test/', { mode: 'no-cors' }).catch(() => {}))
    assert.ok(connections() > 0, 'the server for outside names is reachable')
    assert.deepEqual(errors, [])
  })
})
