/**
 * Checks notifications in the packaged app with cards filed by fishball-core's own tools. Needs `npm run package:mac`.
 * It sends real notifications, and removes its own at the end. An approval needs a real request of a session, so only the unit tests have one.
 *
 *   node_modules/.bin/node packages/fishball-notifications/test/real-cards.mjs answered
 *   node_modules/.bin/node packages/fishball-notifications/test/real-cards.mjs answered byHand
 *
 * The first form proves that macOS accepts each notification, not that a banner is seen: Electron reports `show` and lists
 * it in its history even while the user has notifications switched off for the app. Its click is Electron's own `click`
 * event, sent by this program. `byHand` proves both, and needs someone to click the banner within two minutes.
 *
 * `answered` says that macOS has asked about Fishball Desktop on this Mac and got an answer, whichever it was. No program can
 * find that out. macOS asks once, at the first use of notifications, and quitting before the answer, as these tests do,
 * leaves them denied. So on a new Mac, first open the app, get one card and answer macOS's question.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { board as readBoard, BRIEF, createProject, startApp, waitFor } from './real-app.mjs'

/** Long enough for a wrong notification to appear. */
const QUIET_MS = 2_000

/** Records what the app's own notifications do, from outside its code. */
const watch = (app) => app.inMain(`
  globalThis.seen = []
  const { prototype } = electron.Notification
  const { show } = prototype
  prototype.show = function () {
    const item = { id: this.id, title: this.title, body: this.body, events: [] }
    seen.push(item)
    Object.defineProperty(item, 'native', { value: this })
    for (const event of ['show', 'failed', 'close']) this.on(event, (_event, reason) => item.events.push(event + (reason ? ': ' + reason : '')))
    return show.call(this)
  }`)
const seen = (app) => app.inMain('return globalThis.seen')
const click = (app, id) => app.inMain(`seen.findLast((item) => item.id === ${JSON.stringify(id)}).native.emit('click', {})`)
const inWindow = (app, source) => app.inMain(`const window = electron.BrowserWindow.getAllWindows()[0]; ${source}`)
const isFront = (app) => inWindow(app, 'return window.isVisible() && window.isFocused() && !window.isMinimized()')
const view = (app) => app.inPage(`
  const shown = (selector) => [...document.querySelectorAll(selector)].find((element) => element.getClientRects().length > 0)
  const front = shown('[data-fishball-deck-front]')?.getAttribute('data-fishball-deck-card')
  return {
    card: front ? JSON.parse(front)[0] : null,
    project: shown('[data-fishball-taskboard] [data-fishball-breadcrumb] [data-fishball-quote]')?.getAttribute('data-fishball-quote') ?? null,
    conversation: document.documentElement.hasAttribute('data-fishball-session') && !!shown('[data-composer-input]'),
    dialog: !!shown('[role=dialog][aria-modal=true]'),
  }`)
/** Main's row also has the number of open cards, on a line of its own. */
const press = (app, text) => waitFor(`the button ${text}`, () => app.inPage(`const button = [...document.querySelectorAll('button')].find((item) => item.innerText.trim().split('\\n')[0] === ${JSON.stringify(text)}); button?.click(); return !!button`))

/** The real viewer with a synthetic session open, below the app's own titlebar. */
async function openViewer(app) {
  await app.inPage(`[...document.querySelectorAll('button')].find((item) => ['Local Agents', '本地智能体'].includes(item.innerText.trim())).click()`)
  await waitFor('the session list', () => app.inPage(`return !!document.querySelector('[data-fishball-local-agents] .fla-row')`))
  await app.inPage(`document.querySelector('[data-fishball-local-agents] .fla-row').click()`)
  await waitFor('the session', () => app.inPage(`return !!document.querySelector('[data-fla-scroll] article')`))
}

/** One call by Fishball, with its answer. */
async function call(app, tool, args) {
  const text = await (await app.say({ tool, args })).result()
  try { return JSON.parse(text) } catch { throw new Error(`${tool} failed: ${text}`) }
}
const ask = (questions) => ({ tool: 'ask_user', args: { questions } })
const askNow = (app, questions) => call(app, 'ask_user', { questions })
const question = (header, more = {}) => ({ id: 'q1', question: `Synthetic question about ${header}`, header, options: [{ label: 'Yes' }, { label: 'No' }], ...more })
const inProject = { without: 'taskboard_project_message' }
const DECISION = { reason: 'Synthetic decision', hook: { kind: 'userFeedback', question: { question: 'Synthetic choice?', header: 'Choice', options: [{ label: 'Yes' }, { label: 'No' }] } } }
/**
 * A task in a project below another one, waiting for the owner's review, and one in the upper project with a question. The session of each
 * project files its own.
 */
async function fileReview(app) {
  const asked = app.model.next({ ...inProject, tool: 'taskboard_add', args: { tasks: [{ title: 'Asking task', ...BRIEF, status: 'blocked', block: DECISION }] } })
  const { project: parent } = await call(app, 'taskboard_project', createProject('Synthetic parent').args)
  assert.ok(JSON.parse(await asked).created)
  const { promise: filed, resolve } = Promise.withResolvers()
  app.model.next({
    ...inProject, tool: 'taskboard_add', args: { tasks: [{ title: 'Synthetic task', ...BRIEF, status: 'blocked', block: { reason: 'Synthetic wait', hook: { kind: 'time', at: Date.now() + 86_400_000 } } }] },
    then: (added) => ({ tool: 'taskboard_update', args: { id: JSON.parse(added).created[0].id, status: 'awaiting_review', review: { whatToReview: 'The synthetic page', howToVerify: 'Look at it' } }, finish: resolve }),
  })
  const { project } = await call(app, 'taskboard_project', createProject('Synthetic project', { parent_project_id: parent.id }).args)
  const text = await filed
  const { task } = JSON.parse(text)
  assert.equal(task?.status, 'awaiting_review', text)
  // The tool does not tell it.
  const { review } = (await readBoard(app)).tasks.find(({ id }) => id === task.id)
  assert.ok(review?.id, 'the review is on the board')
  return { parent, project, review: review.id }
}

async function expectOne(app, count, id) {
  await waitFor(`notification ${count}`, async () => (await seen(app)).length >= count)
  await sleep(QUIET_MS)
  const all = await seen(app)
  assert.equal(all.length, count, JSON.stringify(all))
  if (id) assert.equal(all.at(-1).id, id)
  await waitFor('macOS has accepted it', async () => (await seen(app)).at(-1).events.length > 0)
  assert.deepEqual((await seen(app)).at(-1).events, ['show'])
  return all.at(-1)
}
const expectNone = async (app, count) => { await sleep(QUIET_MS); assert.equal((await seen(app)).length, count) }

async function cardsAndClicks(log) {
  const app = await startApp()
  try {
    await (await app.connect()).ready()
    await watch(app)
    await app.say()
    await waitFor('a reply', () => app.inPage(`return document.body.innerText.includes('Synthetic reply.')`))
    await expectNone(app, 0)
    log('a chat message and its reply: 0')

    const { cardId } = await askNow(app, [question('Colour'), question('Size', { id: 'q2' }), question('Shape', { id: 'q3' })])
    let shown = await expectOne(app, 1, cardId)
    assert.equal(shown.title, 'Question: Colour')
    log('a card with three questions: 1, accepted by macOS')
    const notice = await askNow(app, [{ id: 'n', question: 'Synthetic news', notice: true }])
    assert.equal((await expectOne(app, 2, notice.cardId)).title, 'Notice: Synthetic news')
    log('a notice: 1')

    const board = await fileReview(app)
    await expectOne(app, 4)
    const byTitle = async (title) => (await seen(app)).find((item) => item.title === title)
    shown = await byTitle('Synthetic project · Review: Synthetic task')
    assert.equal(shown?.id, board.review)
    const feedback = await byTitle('Synthetic parent · Question: Choice')
    assert.ok(feedback, JSON.stringify(await seen(app)))
    log('a Task Board review and a Task Board question: 1 each, each with its own project')

    // A session in the viewer, a dialog over it, and the window put away.
    await openViewer(app)
    await press(app, 'Settings')
    await waitFor('Settings is open', async () => (await view(app)).dialog)
    await inWindow(app, 'window.close()')
    await waitFor('hidden', () => inWindow(app, 'return !window.isVisible()'))
    await click(app, shown.id)
    await waitFor('the window is in front', () => isFront(app))
    await waitFor('the review and its project', async () => { const now = await view(app); return now.card === shown.id && now.project === board.project.id && !now.dialog })
    log('its click from a hidden window, the viewer with a session and Settings: exact project and card')

    await click(app, feedback.id)
    await waitFor('the question and its project', async () => { const now = await view(app); return now.card === feedback.id && now.project === board.parent.id })
    log('the click on the other one, with the board already open: its own project and card')

    await press(app, 'Local Agents')
    await inWindow(app, 'window.minimize()')
    await waitFor('minimised', () => inWindow(app, 'return window.isMinimized()'))
    await click(app, cardId)
    await waitFor('the window is in front', () => isFront(app))
    await waitFor('the question', async () => { const now = await view(app); return now.card === cardId && now.conversation })
    log('a card without a project, from a minimised window: conversation and card')

    // The composer may belong to the session of a project now.
    await press(app, 'Everything')
    await app.ready()
    await call(app, 'ask_user_withdraw', { cardId: notice.cardId }).catch(async (error) => { console.error(await view(app)); throw error })
    await press(app, 'Local Agents')
    await click(app, notice.cardId)
    await waitFor('the conversation', async () => (await view(app)).conversation)
    await sleep(500)
    assert.notEqual((await view(app)).card, notice.cardId)
    await expectNone(app, 4)
    log('a withdrawn card: conversation; no new notification')
  } finally { await finish(app) }
}

async function interruptions(log) {
  const app = await startApp()
  try {
    await (await app.connect()).ready()
    await watch(app)
    const first = await askNow(app, [question('Before')])
    await expectOne(app, 1, first.cardId)

    // The card is filed while the stream is down.
    let release = app.model.hold()
    let filed = await app.say(ask([question('During a disconnect')]))
    await sleep(500)
    await app.inMain('await electron.session.defaultSession.closeAllConnections()')
    release()
    await expectOne(app, 2, JSON.parse(await filed.result()).cardId)
    await app.inMain('await electron.session.defaultSession.closeAllConnections()')
    await sleep(4_000)
    await expectNone(app, 2)
    log('a card filed during a disconnect: 1; another reconnect: 0')

    release = app.model.hold()
    filed = await app.say(ask([question('During a reload')]))
    await sleep(500)
    // Freed only once the old page has gone.
    await inWindow(app, `const gone = new Promise((done) => window.webContents.once('did-navigate', done)); window.webContents.reload(); await gone`)
    release()
    const { cardId } = JSON.parse(await filed.result())
    await (await app.connect()).ready()
    await expectOne(app, 3, cardId)
    await inWindow(app, 'window.webContents.reload()')
    await sleep(500)
    await (await app.connect()).ready()
    await expectNone(app, 3)
    log('a card filed during a reload: 1; another reload: 0')

    const toggle = async (on) => {
      await press(app, 'Plugins')
      // The switch comes with the plugin's own page.
      const find = `document.querySelector('[role=switch][aria-label="Enable fishball-notifications"]')`
      // The list can lose a press while it is still loading.
      await waitFor('the plugin switch', async () => {
        if (await app.inPage(`return !!${find}`)) return true
        await app.inPage(`[...document.querySelectorAll('*')].find((item) => item.children.length === 0 && item.getClientRects().length > 0 && item.textContent.trim() === 'fishball-notifications')?.click()`)
        await sleep(500)
        return false
      })
      await app.inPage(`${find}.click()`)
      await waitFor('the switch has changed', () => app.inPage(`return ${find}?.getAttribute('aria-checked') === '${on}'`))
      await sleep(1_500)
      const reloaded = await app.inPage('return location.href').catch(() => undefined)
      if (!reloaded) await app.connect()
      await press(app, 'Everything')
      await app.ready()
    }
    await toggle(false)
    await askNow(app, [question('While off')])
    await expectNone(app, 3)
    assert.ok((await view(app)).conversation, 'the rest works')
    log('the plugin switched off: 0')
    await toggle(true)
    await expectNone(app, 3)
    const last = await askNow(app, [question('On again')])
    await expectOne(app, 4, last.cardId)
    log('switched on again: 0 for old cards, 1 for a new one')
  } finally { await finish(app) }
}

/** In Chinese and without fishball-generic. The second start finds the cards of the first. */
async function restart(log) {
  const template = JSON.parse(readFileSync(new URL('../../../kernel/profile.json', import.meta.url), 'utf8'))
  const { bundles } = template.dsh.profile
  const bundled = { ...template, dsh: { profile: { bundles: bundles.filter((name) => name !== 'fishball-generic') } }, fishballDesktop: { seen: bundles } }
  let app = await startApp({ language: 'zh-CN', bundles: bundled })
  try {
    await (await app.connect()).ready()
    await watch(app)
    const { cardId } = await askNow(app, [question('颜色')])
    assert.equal((await expectOne(app, 1, cardId)).title, '问题: 颜色')
    await fileReview(app)
    await expectOne(app, 3)
    assert.deepEqual((await seen(app)).slice(1).map(({ title }) => title).sort(), ['Synthetic parent · 问题: Choice', 'Synthetic project · 复核: Synthetic task'])
    log('Chinese, without fishball-generic: 1 each')
    await openViewer(app)
    await click(app, cardId)
    await waitFor('the question', async () => { const now = await view(app); return now.card === cardId && now.conversation })
    log('a click with a session open in the viewer, without fishball-generic: conversation and card')
    await app.inMain(`for (const { id } of seen) electron.Notification.remove(id)`)
    await app.stop({ keep: true })
    app = await startApp({ language: 'zh-CN', home: app.home, bundles: undefined })
    await app.connect()
    await watch(app)
    await app.ready()
    await waitFor('the old cards are listed', () => app.inPage(`return !!document.querySelector('[data-fishball-asks-toggle], [data-fishball-deck-front]')`))
    await expectNone(app, 0)
    log('a restart with three open cards: 0')
  } finally { await finish(app) }
}

/** A person clicks the banner of a review while the window is hidden. */
async function byHand(log) {
  const app = await startApp()
  try {
    await (await app.connect()).ready()
    await watch(app)
    await press(app, 'Local Agents')
    await inWindow(app, 'window.close()')
    const board = await fileReview(app)
    await waitFor('both notifications', async () => (await seen(app)).length === 2)
    await app.inMain(`globalThis.clicked = []; for (const { id, native } of seen) native.on('click', () => clicked.push(id))`)
    log('CLICK the banner "Synthetic project · Review: Synthetic task" now')
    await waitFor('a click on the banner', () => app.inMain(`return clicked.includes(${JSON.stringify(board.review)})`), 120_000)
    await waitFor('the window is in front', () => isFront(app))
    await waitFor('the review and its project', async () => { const now = await view(app); return now.card === board.review && now.project === board.project.id })
    log('a real click on the banner, from a hidden window: exact project and card')
  } finally { await finish(app) }
}

/** Takes this run's notifications out of Notification Center, and no others. */
async function finish(app) {
  const ids = await app.inMain('const ids = globalThis.seen?.map(({ id }) => id) ?? []; electron.Notification.remove(ids); return ids').catch(() => [])
  await sleep(300)
  const left = (await app.delivered().catch(() => [])).filter(({ id }) => ids.includes(id))
  await app.stop()
  assert.deepEqual(left, [], 'no test notification is left')
}

const scenarios = { cardsAndClicks, interruptions, restart, byHand }
const [answered, ...wanted] = process.argv.slice(2)
if (answered !== 'answered') {
  console.error('This sends real notifications. On a Mac that macOS has not asked about Fishball Desktop yet, that would leave them denied.\n'
    + 'Once its question has been answered there, add the word "answered". See the top of this file.')
  process.exit(2)
}
const names = Object.keys(scenarios).filter((name) => wanted.length === 0 ? name !== 'byHand' : wanted.includes(name))
const results = await Promise.allSettled(names.map((name) => scenarios[name]((message) => console.log(`ok   ${name}: ${message}`))))
results.forEach((result, index) => { if (result.status === 'rejected') console.error(`FAIL ${names[index]}:`, result.reason) })
process.exitCode = results.some(({ status }) => status === 'rejected') ? 1 : 0
