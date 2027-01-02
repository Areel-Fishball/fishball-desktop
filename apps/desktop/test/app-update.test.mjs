/** Updates of the app itself, without Electron: a server on this computer stands in for GitHub. Nothing is installed. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { appBuildsUrl, createAppUpdate, listName } from '../src/app-update.mjs'
import { appPaths } from '../src/paths.mjs'
import { appPage } from '../src/test-builds.mjs'
import { createUpdates, textsFor } from '../src/updates.mjs'
import { nameOfApp } from '../src/versions.mjs'

const OWN = 'aaaaaaaaaaaaaaaa'
const OTHER = 'bbbbbbbbbbbbbbbb'
const SETUP = Buffer.from('a setup')
const WINDOWS = { platform: 'win32', arch: 'x64', appFolder: 'C:\\Users\\x\\AppData\\Local\\Programs\\fishball-desktop\\resources\\app', env: { LOCALAPPDATA: 'c:\\users\\X\\AppData\\Local' } }
const MAC = { platform: 'darwin', arch: 'arm64', appFolder: '/Applications/Fishball Desktop.app/Contents/Resources/app' }
const integrityOf = (data) => `sha512-${createHash('sha512').update(data).digest('base64')}`
const testVersion = (number, commit = '1a2b3c4', time = '20270102093000') => `${number}-staging.${time}.${commit}`

/** `answers`: by path below the releases, a status, a body, or what a list says. */
async function github(t) {
  const answers = {}
  const asked = []
  const server = createServer((request, response) => {
    const path = request.url.replace('/fishball-desktop/releases/', '')
    asked.push(path)
    const answer = answers[path] ?? 404
    response.writeHead(typeof answer === 'number' ? answer : 200)
    if (answer === 'half') { response.write('x'); return setTimeout(() => response.destroy(), 20) }
    response.end(typeof answer === 'number' ? '' : answer)
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => { server.close(); server.closeAllConnections() })
  return {
    base: `http://127.0.0.1:${server.address().port}/`, answers, asked,
    put(version, { build = OTHER, file = 'Setup-setup.exe', data = SETUP, list = {}, system = WINDOWS } = {}) {
      const isTest = version.includes('staging')
      const folder = `download/${isTest ? 'staging-build' : `v${version}`}/`
      const text = JSON.stringify({ format: 1, version, build, file, integrity: integrityOf(data), size: data.length, ...list })
      answers[`${isTest ? folder : 'latest/download/'}${listName(system.platform, system.arch)}`] = answers[folder + listName(system.platform, system.arch)] = text
      answers[folder + file] = data
    },
  }
}
function setUp(t, { base, version = '1.6.0', wantsTest = false, system = WINDOWS, ...more } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-app-update-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const paths = appPaths({ HOME: home }, undefined, 'linux')
  mkdirSync(paths.root, { recursive: true })
  const did = []
  const seen = []
  const app = { getVersion: () => version, quit: () => did.push('quit'), relaunch: () => did.push('relaunch') }
  const option = { wantsTest }
  const start = (file) => { did.push(['start', file]); const child = new EventEmitter(); child.unref = () => {}; setImmediate(() => child.emit('spawn')); return child }
  const update = createAppUpdate({ electron: { app, autoUpdater: new EventEmitter(), session: { defaultSession: { fetch } } }, paths, build: OWN, base, wantsTest: () => option.wantsTest, onChange: () => seen.push(update.status?.kind), start, ...system, ...more })
  t.mock.method(console, 'error', () => {})
  return { paths, update, did, seen, option }
}

test('only a release with a higher number is news, and a missing list is not', async (t) => {
  const server = await github(t)
  const { update } = setUp(t, server)
  assert.deepEqual(await update.look(), { kind: 'none' })
  assert.deepEqual(server.asked, ['latest/download/app-win32-x64.json'], 'nothing but the one list')
  for (const version of ['1.5.9', '1.6.0']) { server.put(version); assert.deepEqual(await update.look(), { kind: 'current' }, version) }
  server.put('1.10.0')
  assert.deepEqual(await update.look(), { kind: 'available', version: '1.10.0' })
})

test('the test release counts only for those who want it, and only when the app in it is another one', async (t) => {
  const server = await github(t)
  const { update, option } = setUp(t, server)
  const next = testVersion('1.7.0')
  server.put(next)
  assert.deepEqual(await update.look(), { kind: 'none' })
  option.wantsTest = true
  assert.deepEqual(await update.look(), { kind: 'available', version: next })
  server.put(next, { build: OWN })
  assert.deepEqual(await update.look(), { kind: 'current' }, 'a push that only changes the kernel')
  server.put(testVersion('1.6.0'))
  assert.deepEqual(await update.look(), { kind: 'current' }, 'built before the release that runs')
  server.put(next); server.put('1.7.0')
  assert.deepEqual(await update.look(), { kind: 'available', version: '1.7.0' }, 'the release itself came out')
  delete server.answers['download/staging-build/app-win32-x64.json']
  assert.deepEqual(await update.look(), { kind: 'available', version: '1.7.0' }, 'no test build for this system')
})

test('a test app gets a later build, and the release of its number once test versions are off', async (t) => {
  const server = await github(t)
  const { update, option } = setUp(t, { ...server, version: testVersion('1.7.0'), wantsTest: true })
  const later = testVersion('1.7.0', '0a2b3c4', '20270103093000')
  server.put(later); server.put('1.6.0')
  assert.deepEqual(await update.look(), { kind: 'available', version: later })
  option.wantsTest = false
  update.reset()
  assert.equal(update.status, undefined)
  assert.deepEqual(await update.look(), { kind: 'current' }, 'not back to an older one')
  server.put('1.7.0')
  assert.deepEqual(await update.look(), { kind: 'available', version: '1.7.0' })
})

test('what goes wrong with the search has a name, and never an exception', async (t) => {
  const server = await github(t)
  const { update } = setUp(t, server)
  const list = 'latest/download/app-win32-x64.json'
  for (const [answer, kind] of [[429, 'limit'], [403, 'limit'], [500, 'broken'], ['<html>', 'broken'], ['null', 'broken'], ['', 'broken'], ['half', 'broken']]) {
    server.answers[list] = answer
    assert.deepEqual(await update.look(), { kind }, String(answer))
  }
  for (const change of [{ format: 2 }, { version: 'v2' }, { version: '2.0.0-rc.1' }, { version: testVersion('2.0.0') }, { build: '../x' }, { file: '../x' }, { file: '.x' }, { file: 'a/b' }, { integrity: 'sha1-x' }, { size: 2e9 }, { size: undefined }]) {
    server.put('2.0.0', { list: change })
    assert.deepEqual(await update.look(), { kind: 'broken' }, JSON.stringify(change))
  }
  assert.deepEqual(await setUp(t, { base: 'http://127.0.0.1:1/' }).update.look(), { kind: 'offline' })
  assert.deepEqual(await setUp(t, { base: undefined }).update.look(), { kind: 'none' })
})

test('a test that only brings a registry never reaches GitHub', () => {
  assert.equal(appBuildsUrl(), 'https://github.com/Areel-Fishball/')
  assert.equal(appBuildsUrl('https://evil.test', 'https://evil.test'), 'https://github.com/Areel-Fishball/')
  assert.equal(appBuildsUrl(undefined, 'http://127.0.0.1:1'), undefined)
  assert.equal(appBuildsUrl('http://127.0.0.1:2', 'http://127.0.0.1:1'), 'http://127.0.0.1:2/')
})

test('Windows: the setup is downloaded and checked when the user asks, and opened when they ask again', async (t) => {
  const server = await github(t)
  const { paths, update, did, seen } = setUp(t, server)
  server.put('1.7.0')
  await update.install(); await update.download()
  await update.look()
  await update.install()
  assert.ok(!server.asked.some((path) => path.endsWith('.exe')), 'not by itself')
  await update.download()
  assert.deepEqual(update.status, { kind: 'ready', version: '1.7.0' })
  const file = join(paths.appDownloads, 'Setup-setup.exe')
  assert.deepEqual(readFileSync(file), SETUP)
  assert.deepEqual(await update.look(), { kind: 'ready', version: '1.7.0' }, 'the next search leaves it alone')
  assert.deepEqual(did, [])
  await update.install()
  assert.deepEqual(did, [['start', file], 'quit'])
  assert.deepEqual(seen, ['available', 'downloading', 'ready', 'installing'])

  // Put off, and the app was started again: the file is still good.
  const before = server.asked.length
  const again = createAppUpdate({ electron: { app: { getVersion: () => '1.6.0' }, session: { defaultSession: { fetch } } }, paths, build: OWN, base: server.base, wantsTest: () => false, ...WINDOWS })
  await again.look(); await again.download()
  assert.equal(again.status.kind, 'ready')
  assert.ok(server.asked.slice(before).every((path) => path.endsWith('.json')), 'only the list')
  writeFileSync(join(paths.appDownloads, 'old.exe'), '')
  server.put('1.6.0')
  await createAppUpdate({ electron: { app: { getVersion: () => '1.7.0' }, session: { defaultSession: { fetch } } }, paths, build: OWN, base: server.base, wantsTest: () => false, ...WINDOWS }).look()
  assert.deepEqual(readdirSync(paths.appDownloads), [], 'once it is installed, nothing stays')
})

test('a file that is not the one in the list is never opened', async (t) => {
  const server = await github(t)
  for (const [served, kind] of [[Buffer.from('a setuq'), 'package'], [Buffer.from('a setup and more'), 'package'], [500, 'download'], ['half', 'package'], [404, 'download']]) {
    const { paths, update, did } = setUp(t, server)
    server.put('1.7.0')
    server.answers['download/v1.7.0/Setup-setup.exe'] = served
    await update.look(); await update.download()
    // Cut short it is an error of the network or a wrong hash, as the connection ends.
    assert.ok(served === 'half' ? ['package', 'download'].includes(update.status.kind) : update.status.kind === kind, `${served}: ${update.status.kind}`)
    await update.install()
    assert.deepEqual(did, [])
    assert.deepEqual(readdirSync(paths.appDownloads), [])
    assert.equal((await update.look()).kind, 'available', 'it can be tried again')
  }
  const { paths, update, did } = setUp(t, server)
  server.put('1.7.0')
  await update.look(); await update.download()
  writeFileSync(join(paths.appDownloads, 'Setup-setup.exe'), 'changed')
  await update.install()
  assert.deepEqual([update.status.kind, did], ['install', []])
})

test('what came out after the notice is what is downloaded', async (t) => {
  const server = await github(t)
  const { paths, update, seen } = setUp(t, { ...server, wantsTest: true })
  const [first, second] = [testVersion('1.7.0'), testVersion('1.7.0', '0a2b3c4', '20270103093000')]
  server.put(first)
  await update.look()
  // The same address has another file now, and the list says so.
  const other = Buffer.from('another setup')
  server.put(second, { data: other })
  await update.download()
  assert.deepEqual(update.status, { kind: 'ready', version: second })
  assert.deepEqual(readdirSync(paths.appDownloads).map((name) => readFileSync(join(paths.appDownloads, name), 'utf8')), ['another setup'])
  assert.deepEqual(seen, ['available', 'downloading', 'downloading', 'ready'])
})

test('the other kind of versions ends a download', async (t) => {
  const server = await github(t)
  const { update, seen } = setUp(t, server)
  server.put('1.7.0')
  await update.look()
  const done = update.download()
  update.reset()
  await done
  assert.equal(update.status, undefined)
  assert.deepEqual(seen, ['available', 'downloading'])
})

test('the Mac leaves it to Electron\'s updater, which reads the same list', async (t) => {
  const server = await github(t)
  const autoUpdater = Object.assign(new EventEmitter(), { calls: [], setFeedURL({ url }) { this.calls.push(url) }, checkForUpdates() { setImmediate(() => this.emit(...this.answer)) }, quitAndInstall() { this.calls.push('install') } })
  const make = () => {
    const { paths, did } = setUp(t, server)
    return { did, update: createAppUpdate({ electron: { app: { getVersion: () => '1.6.0', relaunch: () => did.push('relaunch'), quit: () => did.push('quit') }, autoUpdater, session: { defaultSession: { fetch } } }, paths, build: OWN, base: server.base, wantsTest: () => false, ...MAC }) }
  }
  server.put('1.7.0', { system: MAC, file: 'App.zip' })
  const { update, did } = make()
  await update.look()
  autoUpdater.answer = ['update-downloaded']
  await update.download()
  assert.equal(update.status.kind, 'ready')
  assert.ok(!server.asked.some((path) => path.endsWith('.zip')), 'we do not fetch it ourselves')
  void update.install()
  assert.deepEqual(autoUpdater.calls, [`${server.base}fishball-desktop/releases/download/v1.7.0/app-darwin-arm64.json`, 'install'])
  autoUpdater.emit('error', new Error('synthetic'))
  await new Promise(setImmediate)
  assert.deepEqual([update.status.kind, did], ['install', ['relaunch', 'quit']], 'the window is gone by then')
  for (const answer of [['error', new Error('not signed')], ['update-not-available']]) {
    const { update: failing } = make()
    await failing.look()
    autoUpdater.answer = answer
    await failing.download()
    assert.equal(failing.status.kind, 'download')
  }
  assert.deepEqual(['update-downloaded', 'update-not-available', 'error'].map((name) => autoUpdater.listenerCount(name)), [0, 0, 0])
})

test('Linux asks the system for the password, and closing that question changes nothing', async (t) => {
  const server = await github(t)
  const system = { platform: 'linux', arch: 'x64', appFolder: '/opt/fishball-desktop/resources/app' }
  let answer
  const ran = []
  const { paths, update, did } = setUp(t, { ...server, system, exists: () => true, run: async (...args) => { ran.push(args); if (answer) throw Object.assign(new Error('synthetic'), { code: answer }) } })
  server.put('1.7.0', { system, file: 'x-amd64.deb' })
  await update.look(); await update.download()
  answer = 126
  await update.install()
  assert.deepEqual([update.status.kind, did], ['ready', []])
  answer = undefined
  await update.install()
  assert.deepEqual(ran.at(-1), ['/usr/bin/pkexec', ['/usr/bin/apt-get', 'install', '-y', join(paths.appDownloads, 'x-amd64.deb')]])
  assert.deepEqual(did, ['relaunch', 'quit'])
})

test('an app that is somewhere else has only the download page', async (t) => {
  const server = await github(t)
  for (const system of [{ ...WINDOWS, appFolder: 'D:\\portable\\resources\\app' }, { ...WINDOWS, env: {} }, { platform: 'linux', arch: 'x64', appFolder: '/home/x/app' }, { platform: 'freebsd', arch: 'x64', appFolder: '/opt/x' }]) {
    const { paths, update } = setUp(t, { ...server, system })
    server.put('1.7.0', { system })
    await update.look(); await update.download()
    assert.deepEqual([update.canInstall(), update.status.kind, existsSync(paths.appDownloads)], [false, 'available', false])
  }
})

/** The whole of it as the user sees it, with a kernel process that only says `result`. */
async function shown(t, { result, server, version = '1.6.0', told, isOn = false }) {
  const { paths } = setUp(t)
  const home = join(paths.root, 'shell')
  mkdirSync(join(home, 'src'), { recursive: true })
  const answer = join(home, 'answer.json')
  writeFileSync(answer, JSON.stringify(result))
  writeFileSync(join(home, 'src/update-worker.mjs'), `import { readFileSync } from 'node:fs'\nprocess.send(JSON.parse(readFileSync(${JSON.stringify(answer)}, 'utf8')), () => process.exit(0))`)
  if (told) { mkdirSync(paths.runtimes, { recursive: true }); writeFileSync(paths.noticedFile, JSON.stringify(told)) }
  if (isOn) writeFileSync(paths.testFile, '{"test":true}')
  const notices = []
  const dialogs = []
  const opened = []
  let view
  class WebContentsView {
    webContents = Object.assign(new EventEmitter(), { loadURL: async (url) => { const html = decodeURIComponent(url); notices.push({ text: /role="status">(.*?)<\/div>/.exec(html)[1].replaceAll('&#38;', '&'), buttons: [...html.matchAll(/href="fishball-notice:(\w+)"/g)].map(([, name]) => name), press: (name) => this.webContents.emit('will-frame-navigate', { preventDefault() {}, url: `fishball-notice:${name}` }) }) }, close() {} })
    constructor() { view = this }
    setVisible(isVisible) { this.isVisible = isVisible }
    setBackgroundColor() {}
    setBounds() {}
  }
  const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, isVisible: () => true, getContentBounds: () => ({ width: 1000 }), contentView: { addChildView() {}, removeChildView() {} }, webContents: { executeJavaScript: async () => 'zh-CN' } })
  const electron = {
    app: { getVersion: () => version, getLocale: () => 'zh-CN', relaunch() {}, quit() {} }, autoUpdater: new EventEmitter(), WebContentsView,
    dialog: { showMessageBox: async (_window, options) => { dialogs.push(options); return { response: options.cancelId } } },
    shell: { openExternal: async (url) => { opened.push(url) } },
    session: { defaultSession: { fetch, resolveProxy: async () => 'DIRECT' } },
  }
  let changed = () => {}
  const updates = createUpdates({ electron, paths, appFolder: home, build: OWN, builds: server.base, getWindow: () => window, onChange: () => changed() })
  t.after(() => updates.stop())
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() })
  await updates.begin({ id: '1.6.0_1.6.0', dsh: '0.4.0' }, undefined, Promise.resolve())
  const settle = async (ready) => { for (let i = 0; !ready() && i < 400_000; i++) await new Promise(setImmediate); for (let i = 0; i < 300; i++) await new Promise(setImmediate) }
  return {
    updates, notices, dialogs, opened, paths, settle, answer, isSeen: () => view.isVisible,
    async look(ready = () => false) { let state; t.mock.timers.tick(5_000); await settle(() => ready() || state); return state },
  }
}
const withList = async (t, version, options) => { const server = await github(t); if (version) server.put(version, { system: process, ...options }); return server }
const staged = { kind: 'staged', version: '1.7.0_1.7.0' }

test('a newer app and a newer Fishball are one notice, and its step is the one that brings both', async (t) => {
  const { look, notices, opened, updates } = await shown(t, { result: staged, server: await withList(t, '1.7.0') })
  await look(() => notices.length > 0)
  assert.equal(notices.length, 1)
  assert.equal(notices[0].text, '可更新：Fishball 1.7.0、Fishball Desktop 1.7.0')
  // This test runs in no installed app, so there is the page.
  assert.deepEqual(notices[0].buttons, ['close', 'page'])
  notices[0].press('page')
  assert.deepEqual(opened, ['https://github.com/Areel-Fishball/fishball-desktop/releases/latest'])
  const state = await updates.state()
  assert.deepEqual([state.version, state.text], ['Fishball 1.6.0，DSH 0.4.0', 'Fishball 1.7.0 已准备好，下次启动时生效'])
  assert.deepEqual([state.app, state.step], [{ version: 'Fishball Desktop 1.6.0', text: '可更新至 1.7.0' }, { action: 'page', label: '打开下载页' }])
})

test('a notice is out of sight while a dialog of the page is open, and is not lost', async (t) => {
  const { look, notices, updates, isSeen } = await shown(t, { result: staged, server: await withList(t) })
  updates.setCovered(true)
  await look(() => notices.length > 0)
  assert.equal(isSeen(), false, 'also one that comes meanwhile')
  updates.setCovered(false)
  assert.equal(isSeen(), true)
  updates.setCovered(true)
  assert.equal(isSeen(), false)
  updates.setCovered(false)
  assert.deepEqual([notices.length, isSeen()], [1, true])
})

test('a Fishball that needs a newer app leads to that app, and to the page where there is none', async (t) => {
  const shell = { kind: 'shell', version: '2.0.0' }
  const first = await shown(t, { result: shell, server: await withList(t, '1.7.0') })
  await first.look(() => first.notices.length > 0)
  assert.deepEqual(first.notices.map(({ text }) => text), ['Fishball Desktop 可更新至 1.7.0'])
  t.mock.timers.reset()
  const second = await shown(t, { result: shell, server: await withList(t) })
  await second.look(() => second.notices.length > 0)
  assert.deepEqual(second.notices.map(({ text, buttons }) => [text, ...buttons]), [['新版 Fishball 需要先更新 Fishball Desktop 应用', 'close', 'page']])
})

test('an app that was put off is not brought up again for a week, and a newer Fishball still is', async (t) => {
  const server = await withList(t, '1.7.0')
  const DAY = 24 * 3_600_000
  const told = (days, version = '1.7.0') => ({ app: { version, time: Date.now() - days * DAY } })
  for (const [when, result, text] of [[told(6), { kind: 'current' }, undefined], [told(6), staged, 'Fishball 1.7.0 已准备好，下次启动时生效'], [told(8), { kind: 'current' }, 'Fishball Desktop 可更新至 1.7.0'], [told(1, '1.6.5'), { kind: 'current' }, 'Fishball Desktop 可更新至 1.7.0']]) {
    const { look, notices, updates, settle } = await shown(t, { result, server, told: when })
    if (text) await look(() => notices.length > 0)
    else { await look(() => false && updates); let state; await settle(() => { void updates.state().then((now) => { state = now }); return state?.app.text && state.text }) }
    assert.deepEqual(notices.map((notice) => notice.text), text ? [text] : [])
    t.mock.timers.reset()
  }
})

test('trouble with GitHub is silent until the user asks, and then the dialog names it beside Fishball', async (t) => {
  const server = await withList(t)
  server.answers[`latest/download/${listName()}`] = 429
  const { look, notices, dialogs, updates, settle } = await shown(t, { result: { kind: 'current' }, server })
  await look(() => server.asked.length > 0)
  assert.deepEqual(notices, [])
  updates.menuItems[0].click()
  await settle(() => dialogs.length > 0)
  assert.equal(dialogs[0].message, '版本与更新')
  assert.equal(dialogs[0].detail, 'Fishball 1.6.0，DSH 0.4.0\n已是最新版本\n\nFishball Desktop 1.6.0\n检查失败：GitHub 拒绝访问')
  assert.deepEqual(dialogs[0].buttons, ['OK'])
  server.put('1.7.0', { system: process })
  updates.menuItems[0].click()
  await settle(() => dialogs.length > 1)
  assert.match(dialogs[1].detail, /可更新至 1\.7\.0$/)
  assert.deepEqual(dialogs[1].buttons, ['打开下载页', '稍后'])
  assert.deepEqual(notices, [], 'the dialog has said it')
})

test('every state of the app has its words in both languages, in one sentence', () => {
  const [en, zh] = ['en', 'zh'].map(textsFor)
  assert.deepEqual(Object.keys(en.app).sort(), Object.keys(zh.app).sort())
  for (const words of [en, zh]) for (const [kind, text] of Object.entries(words.app)) assert.doesNotMatch(text({ version: '1.7.0', folder: '/x' }), /[.。，]$|undefined/, kind)
  assert.equal(nameOfApp(testVersion('1.7.0', 'g0123456'), true), '1.7.0 测试版 0123456')
  assert.equal(nameOfApp('1.7.0'), '1.7.0')
  assert.match(appPage(true), /tag\/staging-build$/)
})
