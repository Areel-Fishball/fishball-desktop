import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { installNotifications, readCard } from '../src/notifications.mjs'

const ORIGIN = 'http://127.0.0.1:5000'
const CARD = { id: 'ask-1', projectId: 'p_1', title: 'Project · Question: Title', body: 'Text' }

/** Electron's side, reduced to what the module uses. */
function setup() {
  const made = []
  class Notification extends EventEmitter {
    static isSupported = () => true
    constructor(options) { super(); this.options = options; made.push(this) }
    show() { this.shown = true }
  }
  const handlers = {}
  const ipcMain = { handle: (name, run) => { handlers[name] = run }, on: (name, run) => { handlers[name] = run } }
  const page = Object.assign(new EventEmitter(), { mainFrame: { url: `${ORIGIN}/` }, sent: [], isDestroyed: () => false, send: (...message) => page.sent.push(message) })
  const logs = []
  let raised = 0
  installNotifications({
    electron: { app: { focus() {} }, ipcMain, Notification }, getOrigin: () => ORIGIN, getWindow: () => ({ webContents: page }),
    showWindow: () => { raised++ }, log: (line) => logs.push(line),
  })
  const own = { sender: page, senderFrame: page.mainFrame }
  return { made, page, logs, own, raised: () => raised, notify: (payload, event = own) => handlers['fishball:notify-card'](event, payload), listen: (event = own) => handlers['fishball:notification-listener'](event) }
}

test('a payload has only the four text fields, in limits', () => {
  assert.deepEqual(readCard(CARD), CARD)
  assert.ok(readCard({ id: 'review:1', title: 'x', body: '' }))
  for (const bad of [undefined, null, 'x', [], {}, { ...CARD, id: '' }, { ...CARD, id: '../x' }, { ...CARD, id: 'a'.repeat(201) }, { ...CARD, id: 1 },
    { ...CARD, projectId: 'file:///x' }, { ...CARD, projectId: null }, { ...CARD, title: ' ' }, { ...CARD, title: 'x'.repeat(301) },
    { ...CARD, body: 'x'.repeat(401) }, { ...CARD, body: {} }]) {
    assert.equal(readCard(bad), undefined, JSON.stringify(bad))
  }
  assert.deepEqual(readCard({ ...CARD, icon: '/x.png', url: 'https://x.test' }), CARD, 'a newer kernel may send more, which is left out')
})

test('only the host page in the window itself is heard', () => {
  const { made, page, own, notify, listen } = setup()
  const others = [
    { sender: page, senderFrame: null },
    { sender: page, senderFrame: { url: `${ORIGIN}/` } },
    { sender: { mainFrame: page.mainFrame }, senderFrame: page.mainFrame },
  ]
  for (const event of others) { assert.equal(notify(CARD, event), false); listen(event) }
  page.mainFrame.url = 'https://evil.test/'
  assert.equal(notify(CARD), false)
  page.mainFrame.url = `${ORIGIN}/`
  assert.equal(made.length, 0)
  assert.equal(notify(CARD, own), true)
  assert.deepEqual(made[0].options, { id: CARD.id, title: CARD.title, body: CARD.body })
  made[0].emit('click')
  assert.deepEqual(page.sent, [], 'none of the others became the listener')
})

test('a click raises the window and reaches the page once, also after a reload', () => {
  const { made, page, notify, listen, raised } = setup()
  listen()
  notify(CARD)
  made[0].emit('click')
  assert.equal(raised(), 1)
  assert.deepEqual(page.sent, [['fishball:notification-click', { id: 'ask-1', projectId: 'p_1' }]])

  notify({ id: 'ask-2', title: 'x', body: '' })
  page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  made[1].emit('click')
  assert.equal(page.sent.length, 1, 'kept while the page loads')
  listen()
  assert.deepEqual(page.sent[1], ['fishball:notification-click', { id: 'ask-2' }])
  listen()
  assert.equal(page.sent.length, 2)
  for (let count = 0; count < 20; count++) { page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }); listen() }
  assert.equal(page.listenerCount('did-start-navigation'), 1)
})

test('a refusal by macOS is logged without the text of the card', () => {
  const { made, logs, notify } = setup()
  notify(CARD)
  made[0].emit('failed', {}, 'not allowed')
  assert.deepEqual(logs, ['notification not shown: not allowed'])
})
