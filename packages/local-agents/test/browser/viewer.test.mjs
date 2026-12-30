/** The built viewer on a real DSH host. Run `npm run build` first, then `npm run test:browser -w fishball-local-agents`. */
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { FIXTURE_FILES } from '@fishball-desktop/contract/fixtures'
import { SAMPLE_MESSAGES, SAMPLE_SESSIONS } from '@fishball-desktop/contract/sample'
import { MockRoutes, startHarness } from './harness.mjs'
import { frame, migrated, V0_FILE, v0Rows, v0Session } from '../dsh-v0.ts'
import { addHostileSession, readHostileSession } from './hostile.mjs'

/** Set to a folder to keep screenshots for a visual check. */
const { SCREENSHOTS } = process.env
if (SCREENSHOTS) mkdirSync(SCREENSHOTS, { recursive: true })

const KEY = 'claude-code:sample'
const text = (id, seq, body, role = 'assistant') => ({ id, seq, role, at: 1_767_600_000_000 + seq * 1_000, blocks: [{ type: 'text', text: body }] })
const many = (count, name = 'message') => Array.from({ length: count }, (_, index) =>
  text(`${name}-${index}`, index, `${name} ${index}\n\n${'Some longer text to wrap. '.repeat(index % 7)}`, index % 5 ? 'assistant' : 'user'))
const session = (key, extra = {}) => ({ key, agent: key.split(':')[0], nativeId: key, title: key, cwd: '/work/demo', updatedAt: Date.now(), status: 'idle', ...extra })

let harness
before(async () => { harness = await startHarness() })
after(() => harness?.stop())

/** Run a test in its own page, then check what must hold for every page. */
const viewer = (name, options, body) => test(name, async () => {
  const routes = await new MockRoutes().start()
  routes.sessions = SAMPLE_SESSIONS
  for (const { key } of SAMPLE_SESSIONS) routes.messages.set(key, [...SAMPLE_MESSAGES])
  options.setup?.(routes)
  // A server left open would keep the whole run from ending.
  const opened = await harness.open({ ...options, routes: options.real ? undefined : routes }).catch((error) => { routes.stop(); throw error })
  const { page } = opened
  const panel = page.locator('[data-fishball-local-agents]')
  const row = (key) => panel.locator(`[data-row="${key}"]`)
  const scroll = panel.locator('[data-fla-scroll]')
  try {
    await body({
      ...opened, routes, panel, row, scroll,
      metrics: () => scroll.evaluate((element) => ({
        fromBottom: element.scrollHeight - element.scrollTop - element.clientHeight, top: element.scrollTop, drawn: element.querySelectorAll('article').length,
      })),
      shot: async (file) => { if (SCREENSHOTS) await page.screenshot({ path: `${SCREENSHOTS}/${file}.png` }) },
    })
    assert.deepEqual(opened.errors, [], 'no script error')
    assert.deepEqual(opened.external, [], 'no request leaves the host')
  } finally {
    await opened.context.close()
    routes.stop()
  }
})

const eventually = async (check, message, timeout = 8_000) => {
  for (const end = Date.now() + timeout; ; await sleep(50)) {
    if (await check()) return
    assert.ok(Date.now() < end, `timed out: ${message}`)
  }
}

describe('Local Agents viewer', { concurrency: 4 }, () => {
  viewer('list: filter, search and every empty state', {}, async ({ panel, page, routes, row }) => {
    await row(KEY).waitFor()
    assert.equal(await panel.locator('[data-row]').count(), 4)
    assert.match(await row(KEY).innerText(), /Live/)
    assert.match(await row(KEY).innerText(), /demo/)

    await panel.getByRole('button', { name: 'Codex', exact: true }).click()
    await row(KEY).waitFor({ state: 'detached' })
    assert.equal(await panel.locator('[data-row]').count(), 1)

    const search = panel.getByRole('textbox', { name: 'Search title or folder' })
    await search.fill('nothing like this')
    await panel.getByText('No matching sessions').waitFor({ timeout: 15_000 })
    await panel.getByRole('button', { name: 'Clear search' }).click()
    await row('codex:sample').waitFor()

    routes.sessions = SAMPLE_SESSIONS.filter(({ agent }) => agent !== 'antigravity')
    await panel.getByRole('button', { name: 'Antigravity', exact: true }).click()
    await panel.getByText('No Antigravity sessions found').waitFor()

    routes.sessions = []
    await panel.getByRole('button', { name: 'All', exact: true }).click()
    await panel.getByText('No agent sessions yet').waitFor()

    routes.sessions = SAMPLE_SESSIONS
    routes.intercept = (route, _query, response) => route === 'sessions' && (routes.answer(response, { code: 'INTERNAL' }, 500), true)
    await panel.getByRole('button', { name: 'DSH', exact: true }).click()
    await panel.getByText('Could not load sessions.').waitFor()
    routes.intercept = () => false
    await panel.getByRole('button', { name: 'Try again' }).click()
    await row('dsh:sample').waitFor()
    assert.equal(await page.locator('[data-fishball-local-agents] :is(textarea, [contenteditable=true], form)').count(), 0, 'no composer')
  })

  viewer('list: refreshes while the host still scans, and keeps the user\'s place', {
    setup(routes) {
      routes.pageSize = 50
      routes.sessions = []
    },
  }, async ({ page, panel, row, routes, scroll }) => {
    await panel.getByText('Looking for sessions…').waitFor()
    assert.equal(await panel.getByText('No agent sessions yet').count(), 0, 'the first empty answer is not final')
    const start = Date.now()
    const some = Array.from({ length: 110 }, (_, index) => session(`codex:s${index}`, { updatedAt: start - (index + 1) * 60_000 }))
    routes.sessions = some
    routes.messages.set('codex:s60', [text('x', 1, 'the open session')])
    await row('codex:s0').waitFor()

    const search = panel.getByRole('textbox', { name: 'Search title or folder' })
    await search.fill('codex')
    await row('codex:s60').scrollIntoViewIfNeeded().catch(() => undefined)
    await eventually(async () => {
      await panel.locator('.fla-rows').evaluate((element) => { element.scrollTop = element.scrollHeight })
      return await row('codex:s60').count() === 1
    }, 'the second page')
    await row('codex:s60').click()
    await scroll.getByText('the open session').waitFor()
    // At the top, so that both new rows come in above what is visible. One between visible rows moves those below it.
    await row('codex:s60').evaluate((element) => element.scrollIntoView({ block: 'start' }))
    await sleep(300)
    const place = () => row('codex:s60').evaluate((element) => element.getBoundingClientRect().top)
    const before = await place()

    // The scan finds a newer session and one in the second page, which is already loaded.
    routes.sessions = [session('codex:newest', { updatedAt: start }), ...some.slice(0, 55), session('codex:late', { updatedAt: some[54].updatedAt - 1 }), ...some.slice(55)]
    await row('codex:newest').waitFor({ state: 'attached' })
    await row('codex:late').waitFor({ state: 'attached' })
    await sleep(200)
    assert.ok(Math.abs(await place() - before) <= 2, `the list stays where it was, moved ${await place() - before}px`)
    assert.equal(await row('codex:s60').getAttribute('aria-current'), 'true')
    assert.equal(await search.inputValue(), 'codex')
    await scroll.getByText('the open session').waitFor()

    // Nobody looks: nothing is requested.
    await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, value: true }))
    await sleep(300)
    const asked = routes.requests.length
    await sleep(5_500)
    assert.equal(routes.requests.length, asked, 'a hidden window does not refresh')
  })

  viewer('list: pages load on scroll, subagents nest, arrow keys move', {
    setup(routes) {
      routes.pageSize = 50
      routes.sessions = Array.from({ length: 120 }, (_, index) => session(`codex:s${index}`, { updatedAt: 1e12 - index * 10 }))
      routes.sessions.splice(1, 0, session('codex:kid', { parentKey: 'codex:s0', title: 'Kid', updatedAt: 1e12 - 5 }))
      routes.messages.set('codex:kid', [text('k', 1, 'from the subagent')])
    },
  }, async ({ page, panel, row }) => {
    await row('codex:s0').waitFor()
    assert.equal(await row('codex:kid').count(), 0)
    await row('codex:s0').focus()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await row('codex:kid').waitFor()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await panel.getByText('from the subagent').waitFor()
    assert.equal(await row('codex:kid').getAttribute('aria-current'), 'true')
    await eventually(async () => {
      await panel.locator('.fla-rows').evaluate((element) => { element.scrollTop = element.scrollHeight })
      return await panel.locator('[data-row^="codex:"]:not([data-row$="/children"])').count() === 121
    }, 'all pages')
  })

  viewer('timeline: Markdown, thinking, tool cards, diffs and notices', {
    setup: (routes) => routes.messages.set(KEY, [...SAMPLE_MESSAGES, text('md', 5, '## Heading\n\n| a |\n|---|\n| 1 |')]),
  }, async ({ page, panel, row }) => {
    await row(KEY).click()
    await panel.getByRole('heading', { name: 'Heading' }).waitFor()
    await panel.getByRole('table').waitFor()
    await panel.getByText('Conversation compacted.').waitFor()
    assert.equal(await panel.getByText('I should read the file').count(), 0, 'thinking is collapsed')
    await panel.getByRole('button', { name: 'Thinking' }).click()
    await panel.getByText('I should read the file').waitFor()

    const cards = panel.locator('.fla-card')
    assert.equal(await cards.count(), 4)
    for (const [index, state] of ['Done', 'Done', 'Failed', 'Running'].entries()) assert.match(await cards.nth(index).innerText(), new RegExp(state))
    assert.equal(await panel.getByText('File updated.').count(), 0, 'tool output is collapsed')
    const edit = cards.nth(1).getByRole('button', { name: /edit/ })
    await edit.focus()
    await page.keyboard.press('Enter')
    assert.equal(await edit.getAttribute('aria-expanded'), 'true')
    await panel.getByText('File updated.').waitFor()
    assert.match(await cards.nth(1).innerText(), /return "Hi " \+ name[\s\S]*Hello/)
  })

  viewer('timeline: older messages load without a jump, and only the visible ones are drawn', {
    setup: (routes) => routes.messages.set(KEY, many(3_000)),
  }, async ({ panel, row, scroll, page, metrics, routes }) => {
    await row(KEY).click()
    await panel.getByText('message 2999').waitFor()
    await eventually(async () => (await metrics()).fromBottom < 5, 'opens at the newest message')

    const pagesRead = () => routes.requests.filter(({ route }) => route === 'messages').length
    const box = await scroll.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    /** The first message fully below the top edge, and how far below it is. */
    const firstVisible = () => scroll.evaluate((element) => {
      const edge = element.getBoundingClientRect().top
      const found = [...element.querySelectorAll('article')].map((article) => ({ id: article.dataset.message, y: article.getBoundingClientRect().top - edge }))
      return found.filter(({ y }) => y >= 0).sort((a, b) => a.y - b.y)[0]
    })
    const yOf = (id) => scroll.evaluate((element, wanted) =>
      element.querySelector(`[data-message="${wanted}"]`)?.getBoundingClientRect().top - element.getBoundingClientRect().top, id)

    // Hold each older page back, so that the position just before it lands can be compared with the one after.
    let release
    routes.intercept = async (route, query) => {
      if (route === 'messages' && query.get('before')) await new Promise((done) => { release = done })
      return false
    }
    for (let round = 0; round < 5; round++) {
      release = undefined
      await eventually(async () => {
        await page.mouse.wheel(0, -900)
        return release !== undefined
      }, 'scrolling up asks for the page before')
      await sleep(300)
      const read = pagesRead()
      const place = await firstVisible()
      release()
      await eventually(async () => (await scroll.getAttribute('aria-busy')) === 'false', 'the page is shown')
      await sleep(200)
      const moved = Math.abs(await yOf(place.id) - place.y)
      assert.ok(moved <= 2, `${place.id} moved by ${moved}px when page ${read} arrived`)
    }
    assert.ok((await metrics()).drawn < 80, 'a window of messages is drawn')
    routes.intercept = () => false

    // Load everything, then check that scrolling stays quick.
    await eventually(async () => {
      await scroll.evaluate((element) => { element.scrollTop = 0 })
      return await panel.getByText('Start of session').count() === 1
    }, 'reaches the start', 25_000)
    await eventually(async () => (await panel.locator('[data-message="message-0"]').count()) === 1, 'the first message')
    const slowest = await scroll.evaluate(async (element) => {
      const frames = []
      for (let step = 0, last = performance.now(); step < 90; step++) {
        element.scrollTop += 700
        await new Promise(requestAnimationFrame)
        const now = performance.now()
        frames.push(now - last)
        last = now
      }
      return frames.sort((a, b) => a - b)[Math.floor(frames.length * 0.9)]
    })
    console.log(`3,000 messages, scrolling: 90% of frames within ${slowest.toFixed(0)} ms`)
    assert.ok(slowest < 100, `slow frames: ${slowest} ms`)
    assert.ok((await metrics()).drawn < 80)
  })

  viewer('live: follows at the bottom only, replaces by id, and reconnects', {
    setup: (routes) => routes.messages.set(KEY, many(60)),
  }, async ({ panel, row, routes, scroll, metrics }) => {
    await row(KEY).click()
    await eventually(() => routes.streams.get(KEY)?.size === 1, 'the stream opens')
    routes.push(KEY, text('live-1', 100, 'first draft'))
    await panel.getByText('first draft').waitFor()
    await eventually(async () => (await metrics()).fromBottom < 5, 'follows')
    routes.push(KEY, text('live-1', 100, `final text ${'and more '.repeat(200)}`))
    await panel.getByText('final text').waitFor()
    assert.equal(await panel.getByText('first draft').count(), 0)
    await eventually(async () => (await metrics()).fromBottom < 5, 'follows a message that grows')

    const jump = panel.getByRole('button', { name: 'Jump to latest' })
    assert.equal(await jump.count(), 0)
    await scroll.evaluate((element) => { element.scrollTop -= 600 })
    await jump.waitFor()
    const { top } = await metrics()
    routes.push(KEY, text('live-2', 101, 'arrived while reading'))
    await sleep(400)
    assert.ok(Math.abs((await metrics()).top - top) <= 2, 'the view stays where the user reads')
    await jump.click()
    await panel.getByText('arrived while reading').waitFor()
    await jump.waitFor({ state: 'detached' })

    // A dropped connection: the browser reconnects.
    routes.drop(KEY)
    await eventually(() => routes.streams.get(KEY).size === 0, 'the stream is gone')
    await eventually(() => routes.streams.get(KEY).size === 1, 'the stream is back')
    routes.push(KEY, text('live-3', 102, 'after the drop'))
    await panel.getByText('after the drop').waitFor()

    // The host refuses for a while: the viewer says so, then catches up on what it missed.
    let refused = 0
    routes.intercept = (route, _query, response) => route === 'events' && (routes.answer(response, { code: 'INTERNAL' }, 500), refused += 1)
    routes.drop(KEY)
    await eventually(() => refused > 0, 'the host refuses')
    await panel.getByText('Reconnecting').waitFor()
    routes.push(KEY, text('live-4', 103, 'sent while away'))
    routes.intercept = () => false
    await panel.getByText('sent while away').waitFor()
    await panel.getByText('Reconnecting').waitFor({ state: 'detached' })
    assert.equal(routes.streams.get(KEY).size, 1, 'one stream')

    // A rewind sends the dropped message without blocks; it can come back later.
    routes.push(KEY, { ...text('live-4', 103, ''), blocks: [] })
    await panel.getByText('sent while away').waitFor({ state: 'detached' })
    assert.equal(await panel.locator('[data-message="live-4"]').count(), 0)
    routes.push(KEY, text('live-4', 103, 'back again'))
    await panel.getByText('back again').waitFor()

    routes.fail(KEY)
    await panel.getByText('Live updates stopped.').waitFor()
    await sleep(400)
    assert.equal(routes.streams.get(KEY).size, 0, 'does not reconnect by itself')
    await panel.getByRole('button', { name: 'Try again' }).click()
    await eventually(() => routes.streams.get(KEY).size === 1, 'follows again')
    await panel.getByText('Live updates stopped.').waitFor({ state: 'detached' })
  })

  viewer('switching sessions quickly never mixes their messages', {
    setup(routes) {
      routes.sessions = ['a', 'b', 'c'].map((name) => session(`codex:${name}`))
      for (const name of ['a', 'b', 'c']) routes.messages.set(`codex:${name}`, many(5, name))
      // The first session opened answers last.
      routes.intercept = async (route, query) => {
        if (route === 'messages') await sleep({ 'codex:a': 600, 'codex:b': 300, 'codex:c': 50 }[query.get('key')])
        return false
      }
    },
  }, async ({ panel, row, routes }) => {
    for (const name of ['a', 'b', 'c']) await row(`codex:${name}`).click()
    await panel.getByText('c 4').waitFor()
    await sleep(900)
    const shown = await panel.locator('article').evaluateAll((articles) => articles.map((article) => article.dataset.message))
    assert.deepEqual(shown, ['c-0', 'c-1', 'c-2', 'c-3', 'c-4'])
    await row('codex:a').click()
    await panel.getByText('a 4').waitFor()
    await eventually(() => routes.streams.get('codex:a')?.size === 1 && routes.streams.get('codex:c').size === 0, 'only the open session streams')
    routes.push('codex:c', text('late', 9, 'late message of c'))
    await sleep(300)
    assert.equal(await panel.getByText('late message of c').count(), 0)
  })

  viewer('hostile content runs nothing and contacts nobody', { setup: addHostileSession }, async ({ page, panel, routes, context, external, shot }) => {
    await readHostileSession({ page, panel, routes, shot })
    assert.deepEqual(external, [])
    assert.deepEqual(harness.canary.hits, [], 'nothing reached the network')

    // An app link does nothing; a web link opens a new page, on click only, that cannot reach back.
    const before = page.url()
    await panel.getByRole('link', { name: 'app' }).first().click()
    await sleep(200)
    assert.equal(page.url(), before)
    assert.equal(context.pages().length, 1)
    const [popup] = await Promise.all([context.waitForEvent('page'), panel.getByRole('link', { name: 'web', exact: true }).first().click()])
    assert.equal(await popup.evaluate(() => window.opener), null)
    assert.equal(page.url(), before)
    await popup.close()
    external.length = 0
  })

  viewer('timeline: loading, empty, failed and missing sessions', {
    setup: (routes) => routes.messages.set(KEY, []),
  }, async ({ panel, row, routes }) => {
    await row(KEY).waitFor()
    await panel.getByText('Select a session to read it').waitFor()
    await row(KEY).click()
    await panel.getByText('This session has no messages yet').waitFor()
    routes.messages.delete('codex:sample')
    await row('codex:sample').click()
    await panel.getByText('This session is no longer available.').waitFor()
    let release
    routes.intercept = async (route, _query, response) => {
      if (route !== 'messages') return false
      await new Promise((done) => { release = done })
      routes.answer(response, { code: 'INTERNAL' }, 500)
      return true
    }
    await row('dsh:sample').click()
    await panel.getByText('Loading messages…').waitFor()
    await eventually(() => release !== undefined, 'the request')
    release()
    await panel.getByText('Could not load this session.').waitFor()
    routes.intercept = () => false
    await panel.getByRole('button', { name: 'Try again' }).click()
    await panel.getByText('Make the greeting friendlier.').waitFor()
  })

  viewer('sessions without folder or model, DSH hunks, and unfinished calls', {
    setup(routes) {
      const [first, second] = SAMPLE_MESSAGES
      routes.sessions = [session('antigravity:bare', { cwd: undefined, title: 'Bare' }), session('dsh:sample', { title: 'Hunks' })]
      routes.messages.set('antigravity:bare', [first])
      routes.messages.set('dsh:sample', [first, second, { ...first, id: 'odd', seq: 9, at: 1e20 }])
    },
  }, async ({ panel, row }) => {
    await row('antigravity:bare').click()
    assert.equal(await panel.locator('.fla-heading p').innerText(), 'Antigravity')
    await row('dsh:sample').click()
    const cards = panel.locator('.fla-card')
    await cards.nth(1).getByRole('button', { name: /edit/ }).click()
    await cards.nth(1).getByText('@@ ⋯ @@').waitFor()
    assert.equal(await cards.nth(1).getByText('@@ -1,3').count(), 0)
    const animations = await cards.nth(3).evaluate((card) => card.getAnimations({ subtree: true }).filter(({ playState }) => playState === 'running').length)
    assert.equal(animations, 0, 'an unfinished call in an idle session is still')
  })

  viewer('the real routes and adapters, over synthetic transcripts', { real: true }, async ({ panel, scroll, shot }) => {
    const sample = join(harness.home, FIXTURE_FILES.claudeCode)
    const id = 'aaaaaaaa-1111-4111-8111-111111111111'
    const file = join(dirname(sample), `${id}.jsonl`)
    const line = (index, body = `real ${index}`) => JSON.stringify({
      parentUuid: null, isSidechain: false, type: index % 2 ? 'assistant' : 'user', uuid: `u-${index}`, sessionId: id, cwd: '/work/demo',
      timestamp: new Date(1_767_600_000_000 + index * 1_000).toISOString(),
      message: index % 2 ? { model: 'sample-claude', id: `msg-${index}`, type: 'message', role: 'assistant', content: [{ type: 'text', text: body }] } : { role: 'user', content: body },
    }) + '\n'
    writeFileSync(file, `${JSON.stringify({ type: 'custom-title', customTitle: 'Long real session', sessionId: id })}\n${Array.from({ length: 350 }, (_, index) => line(index)).join('')}`)

    // Every adapter's session opens and shows messages.
    for (const agent of ['claude-code', 'codex', 'dsh', 'antigravity']) {
      const first = panel.locator(`[data-row^="${agent}:"]:not([data-row$="/children"])`).filter({ hasNotText: 'Long real session' }).first()
      await first.click()
      await scroll.locator('article').first().waitFor()
      assert.equal(await panel.getByRole('alert').count(), 0, agent)
    }
    await panel.getByRole('button', { name: 'Subagents: 1' }).click()
    await shot('real')

    await panel.getByRole('button', { name: /Long real session/ }).click()
    await scroll.getByText('real 349', { exact: true }).waitFor()
    // Paging shows each message once and in order, across the page boundaries.
    const seen = new Set()
    await eventually(async () => {
      for (const text of await scroll.locator('article').allInnerTexts()) for (const [, index] of text.matchAll(/^real (\d+)$/gm)) seen.add(Number(index))
      const shown = await scroll.locator('article').evaluateAll((articles) => articles
        .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
        .map((article) => Number(/^real (\d+)$/m.exec(article.innerText)?.[1])))
      assert.deepEqual(shown, [...new Set(shown)].sort((a, b) => a - b))
      await scroll.evaluate((element) => { element.scrollTop -= 500 })
      return seen.size === 350 && await panel.getByText('Start of session').count() === 1
    }, 'all 350 messages', 25_000)

    // An append arrives by itself.
    await panel.getByRole('button', { name: 'Jump to latest' }).click()
    appendFileSync(file, line(350, 'appended to the file'))
    await scroll.getByText('appended to the file').waitFor()

    // Another session while the file is replaced: the old page token no longer fits, so the session reloads.
    writeFileSync(`${file}.new`, Array.from({ length: 250 }, (_, index) => line(1_000 + index)).join(''))
    await panel.locator('[data-row^="codex:"]').first().click()
    await panel.getByRole('button', { name: /Long real session/ }).click()
    await scroll.getByText('appended to the file').waitFor()
    renameSync(`${file}.new`, file)
    await eventually(async () => {
      await scroll.evaluate((element) => { element.scrollTop = 0 })
      return await scroll.getByText('real 1000', { exact: true }).count() === 1
    }, 'the rewritten session', 20_000)
    assert.equal(await scroll.getByText('appended to the file').count(), 0)
  })

  viewer('a resumed Claude Code session opens at its true end, with no gap and no copy', { real: true }, async ({ panel, scroll }) => {
    const id = 'bbbbbbbb-2222-4222-8222-222222222222'
    const file = join(dirname(join(harness.home, FIXTURE_FILES.claudeCode)), `${id}.jsonl`)
    const rows = Array.from({ length: 306 }, (_, index) => JSON.stringify({
      type: 'user', uuid: `copy-${index + 1}`, sessionId: id, cwd: '/work/demo', timestamp: new Date(1_767_600_000_000 + index * 1_000).toISOString(),
      message: { role: 'user', content: `copied ${index + 1}` },
    }) + '\n')
    writeFileSync(file, [`${JSON.stringify({ type: 'custom-title', customTitle: 'Resumed session', sessionId: id })}\n`, ...rows.slice(0, 300), ...rows.slice(100, 160), ...rows.slice(300, 304)].join(''))
    // Not innerText: Chrome leaves that empty for a row that it has not drawn yet.
    const shown = () => scroll.locator('article').evaluateAll((articles) => articles
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
      .map((article) => Number(/^copied (\d+)$/.exec(article.querySelector('.fla-bubble')?.textContent)?.[1])))
    const assertNoGap = (numbers) => assert.deepEqual(numbers, numbers.map((_, index) => numbers[0] + index))

    await panel.getByRole('button', { name: /Resumed session/ }).click()
    await scroll.getByText('copied 304', { exact: true }).waitFor()
    const first = await shown()
    assertNoGap(first)
    assert.equal(first.at(-1), 304)
    assert.ok(first.length > 4, 'also shows what was said before the session was resumed')

    // Resumed once more while it is open.
    appendFileSync(file, rows.slice(200, 260).join('') + rows.slice(304).join(''))
    await scroll.getByText('copied 306', { exact: true }).waitFor()
    assertNoGap(await shown())

    const seen = new Set()
    await eventually(async () => {
      const numbers = await shown()
      assertNoGap(numbers)
      for (const number of numbers) seen.add(number)
      await scroll.evaluate((element) => { element.scrollTop -= 400 })
      return seen.size === 306 && await panel.getByText('Start of session').count() === 1
    }, 'all 306 messages', 25_000)
  })

  viewer('a session in DSH\'s old format opens, grows, and moves to the new file while it is open', { real: true }, async ({ panel, scroll }) => {
    const id = 'session-66666666-6666-4666-8666-666666666666'
    const folder = join(harness.home, '.dsh/sessions/-work-old', id)
    mkdirSync(folder, { recursive: true })
    const rows = v0Rows(id)
    const old = join(folder, V0_FILE)
    writeFileSync(old, Buffer.concat(rows.slice(0, 5).map(frame)))
    const row = panel.locator(`[data-row="dsh:${id}"]`)
    await row.click()
    await scroll.getByText('Please look around').waitFor()
    assert.match(await row.innerText(), /An old session/)
    assert.equal(await panel.locator('.fla-card').count(), 3)
    for (const batch of rows.slice(5)) appendFileSync(old, frame(batch))
    await scroll.getByText('All done.').waitFor()

    // DSH converts the session when it opens it, and leaves the old file where it is.
    const s = v0Session(id)
    const more = [{ ...s.user('Said after the move'), seq: 1_000, time: Date.UTC(2026, 0, 6) }]
    writeFileSync(join(folder, 'new.tmp'), Buffer.concat([frame(migrated(rows.flat(), 4)), frame(more)]))
    renameSync(join(folder, 'new.tmp'), join(folder, 'session.v4.jsonl.zstd'))
    await scroll.getByText('Said after the move').waitFor({ timeout: 20_000 })
    for (const text of ['Please look around', 'And now?', 'All done.', 'Said after the move']) assert.equal(await scroll.getByText(text, { exact: true }).count(), 1, text)
    assert.equal(await panel.getByRole('alert').count(), 0)
    assert.equal(await row.count(), 1)
  })

  viewer('a narrow window shows one pane at a time and keeps focus', { width: 480, height: 760 }, async ({ page, panel, row, scroll, shot }) => {
    await row(KEY).waitFor()
    await shot('narrow-list')
    await row(KEY).focus()
    await page.keyboard.press('Enter')
    await scroll.waitFor()
    assert.equal(await row(KEY).isVisible(), false)
    const back = panel.getByRole('button', { name: 'Back to sessions' })
    assert.ok(await back.evaluate((element) => element === document.activeElement), 'focus moves to Back')
    assert.ok(await scroll.evaluate((element) => {
      const box = element.getBoundingClientRect()
      return element.contains(document.elementFromPoint(box.left + box.width / 2, box.bottom - 2)) && box.right <= innerWidth
    }), 'nothing covers the end of the timeline')
    assert.ok(await scroll.evaluate((element) => element.scrollWidth <= element.clientWidth), 'no sideways scrolling')
    await shot('narrow')
    await page.keyboard.press('Enter')
    await row(KEY).waitFor()
    await eventually(() => row(KEY).evaluate((element) => element === document.activeElement), 'focus returns to the row')
  })

  for (const colorScheme of ['light', 'dark']) {
    for (const locale of ['en-US', 'zh-CN']) {
      viewer(`${colorScheme}, ${locale}`, { colorScheme, locale }, async ({ page, panel, row, shot }) => {
        const zh = locale === 'zh-CN'
        await row(KEY).click()
        await panel.getByRole('heading', { name: zh ? '本地智能体' : 'Local Agents' }).waitFor()
        await panel.getByRole('button', { name: /edit/ }).click()
        await panel.getByText(zh ? '改动' : 'Changes', { exact: true }).waitFor()
        await sleep(300)
        await shot(`${colorScheme}-${locale}`)
        const [background, ink] = await panel.evaluate((element) => {
          const brightness = (color) => color.match(/\d+/g).slice(0, 3).reduce((sum, part) => sum + Number(part), 0) / 3
          const style = getComputedStyle(element)
          return [brightness(style.backgroundColor), brightness(style.color)]
        })
        assert.ok(colorScheme === 'dark' ? background < 60 && ink > 180 : background > 230 && ink < 60, `${background} / ${ink}`)
        assert.equal(await page.evaluate(() => document.documentElement.lang.startsWith('zh')), zh)
      })
    }
  }
})
