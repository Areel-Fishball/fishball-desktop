/** The warning before test versions and before the way back, without Electron: who asks, what an answer does, and what happens without one. */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { appPaths } from '../src/paths.mjs'
import { createSetup } from '../src/setup.mjs'
import { createTestWarning, warningFor } from '../src/test-warning.mjs'
import { setWantsTest, wantsTest } from '../src/test-version.mjs'
import { createUpdates } from '../src/updates.mjs'

/** A home, and an update process that finds nothing new. */
function setUp(t, result = { kind: 'current' }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-test-warning-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const paths = appPaths({ HOME: home })
  mkdirSync(paths.root, { recursive: true })
  mkdirSync(join(home, 'src'))
  writeFileSync(join(home, 'src/update-worker.mjs'), `process.send(${JSON.stringify(result)}, () => process.exit(0))`)
  return { home, paths }
}
/** Stands in for the window: each question waits for `answers[i](…)`. */
function asker() {
  const questions = []
  const answers = []
  return { questions, answers, ask: (question) => { questions.push(question); return new Promise((done) => answers.push(done)) } }
}
const until = async (ready) => { for (let i = 0; i < 500 && !ready(); i++) await sleep(10); assert.ok(ready()) }

test('one warning for both ways, in both languages, with one sentence and five seconds', () => {
  for (const language of ['zh-CN', 'en-US']) {
    const [on, off] = [true, false].map((isOn) => warningFor({ isOn, language }))
    assert.equal(on.detail, off.detail)
    assert.doesNotMatch(on.detail, /[。.]/)
    for (const texts of [on, off]) { assert.equal(texts.seconds, 5); assert.ok(texts.wait.includes(texts.confirm) && texts.wait.includes('%')); assert.equal(texts.choice, undefined) }
  }
  assert.deepEqual(warningFor({ isOn: true, language: 'zh', left: { time: 0 } }).choice.slice(0, 2), ['测试版使用哪份数据？', '当前数据'])
  assert.equal(warningFor({ isOn: false, language: 'fr' }).confirm, 'Return to the Release')
})

/** Electron's window, as far as the warning uses it. */
function windows() {
  const all = []
  class BrowserWindow extends EventEmitter {
    constructor(options) { super(); this.options = options; all.push(this) }
    gone = false
    focused = 0
    webContents = Object.assign(new EventEmitter(), { executeJavaScript: async (source) => { this.asked = [...this.asked ?? [], source]; return 180 } })
    removeMenu() {}
    focus() { this.focused++ }
    isDestroyed() { return this.gone }
    destroy() { this.gone = true; this.emit('closed') }
    setContentSize() {}
    show() { this.shown = true }
    async loadFile() { this.webContents.emit('did-finish-load') }
    press(action) { this.webContents.emit('will-frame-navigate', { preventDefault() {}, url: `fishball-warning:${action}` }) }
  }
  return { all, BrowserWindow }
}

test('the window: an answer, a cancel, a close, a second question, and an app that quits', async () => {
  const { all, BrowserWindow } = windows()
  const app = new EventEmitter()
  const parent = { isVisible: () => true }
  const ask = createTestWarning({ electron: { app, BrowserWindow }, appFolder: '/app', getWindow: () => parent })
  const question = { isOn: true, language: 'zh' }

  const first = ask(question)
  const again = ask(question)
  assert.equal(all.length, 1, 'one window for two presses')
  assert.equal(all[0].focused, 1)
  assert.equal(all[0].options.parent, parent)
  await until(() => all[0].shown)
  assert.match(all[0].asked[0], /^show\(/)
  all[0].press('then')
  assert.deepEqual([await first, await again], [{ restore: true }, { restore: true }])

  const answers = [(window) => window.press('cancel'), (window) => window.press('x'), (window) => window.destroy(), (window) => window.webContents.emit('render-process-gone'), () => app.emit('before-quit')]
  for (const end of answers) { const answer = ask(question); end(all.at(-1)); assert.equal(await answer, undefined) }
  const now = ask(question); all.at(-1).press('now'); assert.deepEqual(await now, { restore: false })
  await sleep(1)

  const on = ask(question)
  const off = ask({ isOn: false, language: 'zh' })
  assert.equal(await on, undefined, 'the other question takes its place')
  all.at(-1).press('now')
  assert.deepEqual(await off, { restore: false })
  await sleep(1)
  app.emit('before-quit')
  assert.ok(all.every((window) => window.gone))
})

test('the switch does nothing before the user agrees, and nothing on a cancel', async (t) => {
  const { home, paths } = setUp(t)
  const { ask, questions, answers } = asker()
  const item = { checked: false }
  let ended = 0
  const updates = createUpdates({
    electron: {
      app: { getLocale: () => 'zh-CN', getVersion: () => '1.6.0', relaunch() {}, quit: () => { ended++ } }, Menu: { getApplicationMenu: () => ({ getMenuItemById: () => item }) },
      session: { defaultSession: { resolveProxy: async () => 'DIRECT', fetch: async () => { throw new Error('offline') } } },
    },
    paths, appFolder: home, build: 'b', getWindow: () => undefined, askAboutTest: ask,
  })
  t.after(() => updates.stop())
  await updates.begin({ id: '1.5.0_1.5.0', dsh: '0.4.0' }, undefined, Promise.resolve())

  item.checked = true // as a click on the menu leaves it
  const cancelled = updates.useTest(true)
  assert.equal(item.checked, false)
  await until(() => questions.length === 1)
  assert.deepEqual(questions[0], { isOn: true, left: undefined, language: 'zh-CN' })
  assert.equal(existsSync(paths.testFile), false)
  answers[0](undefined)
  await cancelled
  assert.equal(existsSync(paths.testFile), false)

  const twice = [updates.useTest(true), updates.useTest(true)]
  await until(() => questions.length === 3)
  answers[1]({ restore: false }); answers[2]({ restore: false })
  await Promise.all(twice)
  assert.deepEqual([wantsTest(paths), item.checked], [true, true])

  const released = updates.release()
  answers.at(-1)(undefined)
  assert.equal(await released, false)
  assert.deepEqual([wantsTest(paths), ended, existsSync(paths.againFile)], [true, 0, false])
  const back = updates.release()
  answers.at(-1)({ restore: false })
  assert.equal(await back, true)
  assert.deepEqual([wantsTest(paths), ended, existsSync(paths.againFile)], [false, 1, true])

  const late = updates.useTest(true)
  await until(() => questions.length === 6)
  await updates.stop()
  answers.at(-1)({ restore: false })
  await late
  assert.equal(wantsTest(paths), false, 'the app is quitting')
})

test('the download page goes back to the release only with a yes', async (t) => {
  const { home, paths } = setUp(t, { kind: 'none' })
  setWantsTest(paths, true)
  const { ask, questions, answers } = asker()
  const webContents = Object.assign(new EventEmitter(), { getURL: () => 'file:///src/setup.html', executeJavaScript: async () => {} })
  const starts = join(home, 'starts')
  writeFileSync(join(home, 'src/update-worker.mjs'), `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(starts)}, '.')\nprocess.send({ kind: 'none' }, () => process.exit(0))`)
  const count = () => (existsSync(starts) ? readFileSync(starts, 'utf8').length : 0)
  const setup = createSetup({
    electron: { app: { getLocale: () => 'zh-CN' }, net: { isOnline: () => true }, session: { defaultSession: { resolveProxy: async () => 'DIRECT' } }, shell: {} },
    paths, appFolder: home, build: 'b', again: false, canKeep: false, askAboutTest: ask, getView: () => ({ webContents }),
  })
  t.after(() => setup.stop())
  const press = () => webContents.emit('will-frame-navigate', { url: 'fishball-setup:release' })
  await until(() => count() === 1)
  await sleep(200)
  press(); press()
  assert.equal(questions.length, 1)
  answers[0](undefined)
  await sleep(50)
  assert.deepEqual([wantsTest(paths), count()], [true, 1])
  press()
  answers[1]({ restore: false })
  await until(() => count() === 2)
  assert.equal(wantsTest(paths), false)
})
