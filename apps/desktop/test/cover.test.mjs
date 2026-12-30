/**
 * How the app's own page goes from over Fishball's at the first start, without Electron: both pages are small stand-ins that run what
 * the app gives them, on mocked time. As in Chromium, a page that is covered whole draws no frame.
 */
import assert from 'node:assert/strict'
import { syncBuiltinESMExports } from 'node:module'
import { mock, test } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import vm from 'node:vm'
import { COVERED, createCover } from '../src/cover.mjs'

const ORIGIN = 'http://127.0.0.1:4567/'
const EVENT = 'fishball:uncover'
const PLACE = { x: 400, y: 260, size: 96 }
const SIZE = { width: 800, height: 600 }
const STEP_MS = 5
const FRAME_MS = 15
/** How long the app looks for a guide, says that all is there, and its page takes to answer `leave()`. */
const LOOK_MS = 2_500
const DONE_MS = 900
const LEAVE_MS = 200
/** Longer than all the app may wait for when nothing answers. */
const END_MS = 30_000

/** What Electron gives for a page. `silent`: it never answers, `gone`: it refuses. */
function contents(globals, { silent = false, gone = false } = {}) {
  const page = vm.createContext(globals)
  let destroyed = false
  return {
    isDestroyed: () => destroyed,
    close() { destroyed = true },
    focus() {},
    getURL: () => String(globals.location ?? ''),
    async executeJavaScript(source) {
      if (gone || destroyed) throw new Error('no page')
      if (silent) return new Promise(() => {})
      return structuredClone(await vm.runInContext(source, page))
    },
  }
}

/**
 * Fishball's page in the window and the app's page over it.
 * @param {object} options
 * @param {number} [options.guideAt] when a guide appears that waits, in ms. Without it there is none
 * @param {string} [options.hash] what stands in the address, as no guide has read it
 * @param {object} [options.fishball] how Fishball's page answers, see `contents`
 * @param {object} [options.own] how the app's page answers
 * @param {boolean} [options.leaves] whether the app's page answers `leave()`
 * @param {boolean} [options.draws] false: the window is hidden and draws nothing at all
 */
function setUp(t, { guideAt, hash = '', fishball, own, leaves = true, draws = true } = {}) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  // So that the app's `import { setTimeout } from 'node:timers/promises'` gets the mocked one.
  syncBuiltinESMExports()
  t.after(() => { mock.timers.reset(); syncBuiltinESMExports() })
  const start = Date.now()
  const after = (then, ms) => setTimeout(then, ms)
  /** What happened, in order. */
  const log = []
  const views = new Set()
  const attributes = new Map()
  const guide = () => { attributes.set('data-fishball-guide', 'cover') }
  if (guideAt === 0) guide()
  else if (guideAt !== undefined) after(guide, guideAt)

  const covered = () => [...views].some(({ bounds }) => bounds.y <= 0 && bounds.y + bounds.height >= SIZE.height)
  const frames = new Map()
  let asked = 0
  const drawn = (id) => { if (!frames.has(id)) return; if (!draws || covered()) { after(() => drawn(id), FRAME_MS); return } const draw = frames.get(id); frames.delete(id); draw(Date.now() - start) }
  const location = new URL(hash, ORIGIN)
  const page = {
    location, URL, URLSearchParams, CustomEvent, Event, setTimeout: after, clearTimeout,
    document: { documentElement: { getAttribute: (name) => attributes.get(name) ?? null, hasAttribute: (name) => attributes.has(name) } },
    history: { state: { fishball: 'page' }, replaceState(state, _title, url) { page.history.state = state; if (url !== undefined) location.href = new URL(String(url), location).href } },
    requestAnimationFrame(draw) { frames.set(asked += 1, draw); const id = asked; after(() => drawn(id), FRAME_MS); return id },
    cancelAnimationFrame: (id) => { frames.delete(id) },
    dispatchEvent(event) {
      log.push([event.type, structuredClone(event.detail)])
      if (event.type === EVENT && attributes.has('data-fishball-guide')) attributes.set('data-fishball-guide', 'open')
      return true
    },
  }
  page.window = page
  const ownPage = {
    show: () => {},
    leave: () => new Promise((done) => { if (leaves) after(() => done({ ...PLACE }), LEAVE_MS) }),
  }

  class WebContentsView {
    bounds = { x: 0, y: 0, width: 0, height: 0 }
    webContents = contents(ownPage, own)
    setBounds(bounds) { this.bounds = bounds }
    getBounds() { return this.bounds }
    setBackgroundColor() {}
  }
  const window = {
    webContents: contents(page, fishball),
    getContentBounds: () => ({ x: 0, y: 0, ...SIZE }),
    contentView: { addChildView: (view) => { views.add(view) }, removeChildView: (view) => { if (views.delete(view)) log.push(['away']) } },
    on() {}, off() {}, isDestroyed: () => false,
  }
  const cover = createCover({ WebContentsView, window, colour: '#ffffff' })
  return {
    log, location, page,
    isClosed: () => views.size === 0 && cover.view.webContents.isDestroyed(),
    /** Hands over, and answers how long that took. */
    async handOver() {
      let ended = false
      let failure
      cover.handOver({ kind: 'done' }).then(() => { ended = true }, (error) => { ended = true; failure = error })
      await turn()
      while (!ended && Date.now() - start < END_MS) { mock.timers.tick(STEP_MS); await turn() }
      if (failure) throw failure
      assert.ok(ended, `not handed over after ${END_MS} ms`)
      return Date.now() - start
    },
  }
}

const GUIDES = [
  ['a guide waits', { guideAt: 0 }],
  ['a guide appears while the app looks for it', { guideAt: 1_000 }],
  ['there is no guide', {}],
  ['a guide appears after the app has stopped looking', { guideAt: LOOK_MS + 300 }],
]
for (const [guide, options] of GUIDES) {
  for (const [answer, leaves, detail] of [['with the place of the fish', true, PLACE], ['with null, as the app\'s page does not say where its fish is', false, null]]) {
    test(`B1 ${guide}: Fishball's page is told once, ${answer}, before the app's page goes`, async (t) => {
      const { log, handOver } = setUp(t, { ...options, leaves })
      await handOver()
      assert.deepEqual(log, [[EVENT, detail], ['away']])
    })
  }
}
test('B1 a guide that waits is told once in a window that draws nothing', async (t) => {
  const { log, handOver, isClosed } = setUp(t, { guideAt: 0, draws: false })
  await handOver()
  assert.deepEqual(log, [[EVENT, PLACE], ['away']])
  assert.ok(isClosed())
})

for (const [part, options] of [
  ['the window\'s page never answers', { fishball: { silent: true } }],
  ['the window\'s page refuses', { fishball: { gone: true } }],
  ['the app\'s page never answers', { own: { silent: true } }],
  ['the app\'s page refuses', { own: { gone: true } }],
  ['no page answers', { fishball: { silent: true }, own: { silent: true } }],
]) {
  test(`B2 ${part}: the app's page is closed in the end`, async (t) => {
    const { log, handOver, isClosed } = setUp(t, options)
    await handOver()
    assert.ok(isClosed())
    assert.equal(log.filter(([what]) => what === 'away').length, 1)
  })
}
for (const [part, hash] of [['', ''], [`, with ${COVERED} still in the address`, COVERED]]) {
  test(`B2 without a guide the app's page goes as soon as before, at most 100 ms later${part}`, async (t) => {
    const { handOver, isClosed } = setUp(t, { hash })
    const took = await handOver()
    assert.ok(isClosed())
    // Each of the few steps can end one tick late.
    const limit = LOOK_MS + DONE_MS + LEAVE_MS + 100 + 5 * STEP_MS
    assert.ok(took <= limit, `${took} ms, not ${limit}`)
  })
}

for (const [part, options] of [['no guide', {}], ['no guide, and the app\'s page does not answer', { leaves: false }], ['a guide that has not read it', { guideAt: 0 }]]) {
  test(`B3 ${COVERED} is taken out of the address when the app's page goes: ${part}`, async (t) => {
    const { location, page, handOver } = setUp(t, { ...options, hash: COVERED })
    await handOver()
    assert.equal(location.href, ORIGIN)
    assert.deepEqual(page.history.state, { fishball: 'page' }, 'the page\'s own history state')
  })
}
for (const hash of ['', '#view=settings', '#cover=10']) {
  test(`B3 another address is left alone: "${hash}"`, async (t) => {
    const { location, handOver } = setUp(t, { hash })
    await handOver()
    assert.equal(location.href, ORIGIN + hash)
  })
}
