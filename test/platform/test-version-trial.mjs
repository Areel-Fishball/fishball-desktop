/**
 * The developer option in the packaged app on Linux: to a test version and back, with the user's data, and out of a test version that does not run. Needs
 * `npm run package:linux`, `npm run package:kernel` and a display (Xvfb is enough). Places on this computer stand in for npm and GitHub.
 *
 *   node test/platform/test-version-trial.mjs <folder for the results>
 *
 * TRIAL_RELEASE=npm takes the newest release from npm in place of the kernel of this checkout, and TRIAL_BUILD=<folder> a test build in place of one made of it:
 * `<repository>/releases/download/staging-build/` with its staging.json, as on GitHub.
 */
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { FIXTURE_HOME } from '@fishball-desktop/contract/fixtures'
import { appPaths, PRODUCT_NAME } from '../../apps/desktop/src/paths.mjs'
import { findRuntime, nextRuntime, readJson } from '../../apps/desktop/src/runtimes.mjs'
import { CORE, KERNEL, NPM, partsOf } from '../../apps/desktop/src/versions.mjs'
import { board, createProject, startApp, waitFor } from '../../packages/fishball-notifications/test/real-app.mjs'
import { appFolder } from '../../scripts/lib/app.mjs'
import { changedCore, changedKernel, kernelRegistry, packedPair, pinnedCore, pinnedKernel } from '../../scripts/lib/kernel-registry.mjs'
import { integrityOf } from '../../scripts/lib/packages.mjs'

const results = resolve(process.argv[2] ?? 'dist/trial-test-version')
mkdirSync(results, { recursive: true })
const DOWNLOAD_MS = 120_000
const NEXT = '9.0.0'
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-test-version-')))
const home = join(temp, 'home')
const paths = appPaths({ HOME: home })

/** The app in the shape that `startApp` knows from the Mac. */
function bundle() {
  const built = appFolder('linux')
  const folder = join(temp, 'bundle/Contents')
  mkdirSync(folder, { recursive: true })
  cpSync(built, join(folder, 'MacOS'), { recursive: true, verbatimSymlinks: true })
  symlinkSync('fishball-desktop', join(folder, 'MacOS', PRODUCT_NAME))
  symlinkSync('MacOS/resources', join(folder, 'Resources'))
  return join(temp, 'bundle')
}

/** npm, with one release for now. */
async function releases() {
  if (process.env.TRIAL_RELEASE !== 'npm') return packedPair()
  const newest = async (name) => {
    const document = await fetch(NPM + name).then((response) => response.json())
    const manifest = document.versions[document['dist-tags'].latest]
    return { [manifest.version]: { manifest, data: Buffer.from(await fetch(manifest.dist.tarball).then((response) => response.arrayBuffer())) } }
  }
  return { kernels: await newest(KERNEL), cores: await newest(CORE) }
}

/** GitHub: what is asked for is somewhere else, as there. */
async function github() {
  const files = new Map()
  const server = createServer((request, response) => {
    const [, moved, path] = /^(\/moved)?(.*)$/.exec(request.url)
    if (!files.has(path)) { response.writeHead(404); return response.end() }
    response.writeHead(moved ? 200 : 302, moved ? {} : { location: `/moved${path}` })
    response.end(moved ? files.get(path) : '')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const put = (repository, name, file, { version, data }, integrity = integrityOf(data)) => {
    const at = `/${repository}/releases/download/staging-build/`
    files.set(at + file, data)
    files.set(`${at}staging.json`, JSON.stringify({ format: 1, version, files: { [name]: { file, version, integrity, size: data.length } } }))
  }
  return {
    url: `http://127.0.0.1:${server.address().port}`, files,
    core: (build, integrity) => put('dsh-fishball', CORE, 'fishball-core-staging.tgz', build, integrity),
    kernel: (build) => put('fishball-desktop', KERNEL, 'fishball-desktop-kernel-staging.tgz', build),
    close: () => { server.closeAllConnections(); server.close() },
  }
}
const numbers = (number, commit) => `${number}-staging.2027010209${commit.slice(0, 2)}00.${commit}-0000000`
const ofTest = (make, from, version, edit) => ({ version, data: make(from, version, edit).data })
const core = (version, edit) => ({ version, data: changedCore(version, edit).data })
/** It passes its checks, which run in an empty home, and never starts for the user. */
const breaks = (folder) => { const file = join(folder, 'src/main/index.js'); writeFileSync(file, `if (!process.env.HOME.includes('fishball-check-')) process.exit(7)\n${readFileSync(file, 'utf8')}`) }
function readBuild(folder, repository, name) {
  const at = join(folder, repository, 'releases/download/staging-build')
  const { file, version } = readJson(join(at, 'staging.json')).files[name]
  return { version, data: readFileSync(join(at, file)) }
}

const log = []
async function step(name, run) {
  const started = Date.now()
  const entry = { name, ok: false }
  log.push(entry)
  try { entry.detail = await run(); entry.ok = true } catch (error) { entry.error = String(error.stack ?? error).replaceAll(temp, '<temp>'); throw error } finally {
    entry.seconds = Math.round((Date.now() - started) / 100) / 10
    writeFileSync(join(results, 'result.json'), JSON.stringify(log, null, 2) + '\n')
    console.log(`${entry.ok ? 'ok  ' : 'FAIL'}  ${name} (${entry.seconds} s)${entry.detail ? `: ${JSON.stringify(entry.detail)}` : ''}${entry.error ? `\n${entry.error}` : ''}`)
  }
}

const npm = await kernelRegistry(await releases())
const release = { core: Object.keys(npm.cores)[0], kernel: Object.keys(npm.kernels)[0] }
const builds = await github()
const app = { bundle: bundle() }
let running
const env = { FISHBALL_REGISTRY: npm.url, FISHBALL_TEST_BUILDS: builds.url, ...Object.fromEntries(['DISPLAY', 'XAUTHORITY'].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))) }

/** The dialogs of this start, also once the app has ended. */
const dialogFile = join(temp, 'dialogs.json')
/** @param {number} [answer] the button to press in any dialog */
async function start({ answer } = {}) {
  rmSync(dialogFile, { force: true })
  running = await startApp({ home, kernel: false, language: 'zh-CN', bundle: app.bundle, args: ['--no-sandbox', '--disable-gpu'], env })
  await running.connectMain()
  await running.inMain(`globalThis.dialogs = []; globalThis.relaunched = 0; globalThis.answer = ${answer}; electron.app.relaunch = () => { relaunched++ }
    electron.dialog.showMessageBox = async (...args) => { const options = args.at(-1); dialogs.push({ message: options.message, buttons: options.buttons }); process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(dialogFile)}, JSON.stringify(dialogs)); return { response: answer ?? options.cancelId ?? 0 } }`)
  return running
}
async function open() {
  await start()
  await waitFor('a kernel is there', () => existsSync(paths.currentFile) || running.child.exitCode !== null, DOWNLOAD_MS)
  await running.connect()
  await running.ready()
  await waitFor('the app sees that it is ready', () => readJson(paths.currentFile).ready, 60_000)
  return partsOf(readJson(paths.currentFile).data)
}
async function quit() {
  await running.inMain(`setTimeout(() => electron.app.quit(), 300)`)
  running.page?.close(); running.main.close()
  await waitFor('the app has quit', () => running.child.exitCode !== null, 30_000)
  running.model.close()
  running = undefined
}
const notice = () => running.inMain(`const page = electron.webContents.getAllWebContents().find((item) => item.getURL().startsWith('data:')); return page && !page.isLoading() ? page.executeJavaScript('document.querySelector("[role=status]").innerText') : undefined`)
const title = () => running.inMain('return electron.BrowserWindow.getAllWindows()[0].getTitle()')
const isChecked = () => running.inMain(`return electron.Menu.getApplicationMenu().getMenuItemById('use-test-versions').checked`)
const pressInMenu = () => running.inMain(`electron.Menu.getApplicationMenu().getMenuItemById('use-test-versions').click()`)
const inPage = (action) => running.inPage(`return window.fishballDesktop.testVersion.state(${action ? JSON.stringify(action) : ''})`)
const projects = async () => (await board(running)).projects.map(({ name }) => name).filter((name) => name.endsWith('project')).sort()
async function create(name) {
  const { result } = await running.say(createProject(name))
  assert.equal(JSON.parse(await result()).project.name, name)
}
const wants = () => readJson(paths.testFile)?.test === true
/** The app's page with this file, in any window of it. */
const inAppPage = (file, source) => running.inMain(`const page = electron.webContents.getAllWebContents().find((item) => item.getURL().endsWith(${JSON.stringify(file)})); return page && !page.isLoading() ? page.executeJavaScript(${JSON.stringify(source)}) : undefined`)
const inWarning = (source) => inAppPage('/test-warning.html', source)
const warningIsOpen = () => running.inMain(`return electron.BrowserWindow.getAllWindows().filter((item) => item.webContents?.getURL()?.endsWith('/test-warning.html') && item.isVisible()).length === 1`)
const warningIsGone = () => waitFor('the warning is gone', () => running.inMain(`return !electron.webContents.getAllWebContents().some((item) => item.getURL()?.endsWith('/test-warning.html'))`), 10_000)
/** What the warning says, once it is there. */
async function warning(name) {
  await waitFor('the warning', warningIsOpen, 20_000)
  const text = await inWarning(`document.querySelector('main').innerText`)
  if (name) {
    await sleep(500)
    const png = await running.inMain(`const window = electron.BrowserWindow.getAllWindows().find((item) => item.webContents?.getURL()?.endsWith('/test-warning.html')); return (await window.webContents.capturePage()).toPNG().toString('base64')`)
    writeFileSync(join(results, `${name}.png`), Buffer.from(png, 'base64'))
  }
  return text
}
async function cancelWarning(source = `document.querySelector('#cancel').click()`) { await warning(); await inWarning(`{ ${source}; 0 }`); await warningIsGone() }
/** Presses the button all the time, as somebody in a hurry does. @returns {Promise<number>} the seconds until it did something */
async function agree({ then = false, name, isGone = warningIsGone } = {}) {
  await warning(name)
  const since = Date.now()
  if (then) await inWarning(`document.querySelector('[value=then]').click()`)
  await inWarning(`{ setInterval(() => document.querySelector('#confirm').click(), 50); 0 }`)
  await isGone()
  return Math.round((Date.now() - since) / 100) / 10
}
const copies = () => (existsSync(paths.copies) ? readdirSync(paths.copies).map((name) => name.split('-')[0]).sort() : [])
async function picture(name) {
  const { result } = await running.page.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(results, `${name}.png`), Buffer.from(result.data, 'base64'))
}
const told = (pattern) => waitFor(String(pattern), async () => { const text = await notice(); return pattern.test(text ?? '') && text }, DOWNLOAD_MS)

const given = process.env.TRIAL_BUILD
const first = given
  ? { core: readBuild(given, 'dsh-fishball', CORE), kernel: readBuild(given, 'fishball-desktop', KERNEL) }
  : { core: core(numbers(NEXT, '11aaaaa')), kernel: ofTest(changedKernel, pinnedKernel(), numbers(NEXT, '11bbbbb'), knowsAll) }
function knowsAll(folder) { const file = join(folder, 'package.json'); const manifest = readJson(file); manifest.engines[CORE] = '>=1'; writeFileSync(file, JSON.stringify(manifest)) }
const number = partsOf(`${first.core.version}_${first.kernel.version}`).core.split('-')[0]
const commit = first.core.version.split('.').at(-1).slice(0, 7)
/** The same code as the first one, built once more. */
const again = (build, name) => { const version = build.version.replace(/staging\.(\d+)\.\w{7}/, (_all, time) => `staging.${Number(time) + 1}.22aaaaa`); return { version, data: repack(build.data, version, name) } }
function repack(data, version, name, edit = () => {}) {
  const folder = mkdtempSync(join(temp, 'pack-'))
  writeFileSync(join(folder, 'in.tgz'), data)
  const run = (...args) => process.getBuiltinModule('node:child_process').execFileSync('tar', args, { maxBuffer: 1e9 })
  run('-xzf', join(folder, 'in.tgz'), '-C', folder)
  const inside = join(folder, 'package')
  const file = join(inside, 'package.json')
  writeFileSync(file, JSON.stringify({ ...readJson(file), version }))
  edit(inside)
  return run('-czf', '-', '-C', folder, 'package')
}

let failed = false
try {
  cpSync(FIXTURE_HOME, home, { recursive: true })
  await step('a new user gets the release, and nobody offers a test version', async () => {
    builds.core(first.core); builds.kernel(first.kernel)
    assert.deepEqual(await open(), release)
    await create('First project')
    await sleep(7_000) // the search after the start
    assert.equal(await notice(), undefined)
    assert.equal(await isChecked(), false)
    return release
  })
  await step('switched on in the menu: it is downloaded while the release runs', async () => {
    await pressInMenu()
    const said = await warning('0-warning')
    assert.match(said, /要使用测试版吗？[^]*可能会永久丢失[^]*取消[^]*使用测试版（\d）/)
    assert.equal(await inWarning('document.activeElement.id'), 'cancel')
    assert.equal(await isChecked(), false, 'the menu waits for the answer too')
    await cancelWarning(`dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`)
    assert.equal(wants(), false)
    await pressInMenu(); await inPage('on')
    const seconds = await agree()
    assert.ok(seconds > 4 && seconds < 9, `${seconds} s`)
    const text = await told(/已准备好/)
    assert.match(text, new RegExp(`${number} 测试版 ${commit}`))
    assert.equal(await isChecked(), true)
    assert.deepEqual(copies(), [], 'nothing is copied before the restart')
    await picture('1-ready')
    await quit()
    return { said, seconds, text }
  })
  await step('the test version runs with the data, and a copy is kept', async () => {
    const now = await open()
    assert.deepEqual(now, { core: first.core.version, kernel: first.kernel.version })
    assert.match(await title(), new RegExp(`${number} 测试版 ${commit}`))
    assert.deepEqual(await projects(), ['First project'])
    assert.deepEqual(copies(), ['before'])
    const state = await inPage()
    assert.equal(state.isTest && state.isOn, true)
    await create('Second project')
    await running.inPage(`document.querySelector('[aria-label="设置"], [aria-label="Settings"]').click()`)
    await waitFor('the developer options', () => running.inPage(`const row = document.querySelector('[data-fishball-test-version=runs]'); row?.scrollIntoView(); return !!row && !!row.querySelector('[role=switch]')`), 10_000)
    await picture('2-test-version')
    await running.inPage(`document.querySelector('[role=dialog] button[class*=close]')?.click()`)
    return { title: await title(), state }
  })
  await step('the local DSH in it has the connector of the test version', async () => {
    const ask = (action) => running.inPage(`return fetch('/api/fishball-local-dsh${action ? `/${action}` : ''}', { method: ${action ? "'POST'" : "'GET'"}${action ? ", headers: { 'content-type': 'application/json' }, body: '{}'" : ''} }).then((response) => response.json())`)
    await ask('install')
    await waitFor('the local DSH runs', async () => (await ask()).state === 'running', 90_000)
    const connector = readJson(join(paths.dshHome, 'local-dsh/profiles/local/node_modules/dsh-agent-connector/package.json')).version
    assert.equal(connector, readJson(join(findRuntime(paths, nextRuntime(paths)).folder, 'package.json')).dependencies['dsh-agent-connector'])
    return { connector }
  })
  await step('a newer test build comes as any update', async () => {
    builds.core(again(first.core))
    await running.inMain(`electron.Menu.getApplicationMenu().items[0].submenu.items.find((item) => /检查更新/.test(item.label)).click()`)
    const text = await told(/22aaaaa.*已准备好/)
    await quit()
    assert.match((await open()).core, /22aaaaa/)
    assert.deepEqual(await projects(), ['First project', 'Second project'])
    assert.deepEqual(copies(), ['before'])
    return text
  })
  await step('switched off in the page: the older release comes back with the data from before, and the other data is kept', async () => {
    await inPage('off')
    const said = await warning('3-way-back')
    await cancelWarning()
    assert.deepEqual([wants(), await isChecked()], [true, true])
    await inPage('off')
    await agree()
    const text = await told(/重启后换回/)
    await quit()
    assert.deepEqual(await open(), release)
    assert.deepEqual(await projects(), ['First project'])
    assert.deepEqual(copies(), ['test'])
    assert.equal(await title(), PRODUCT_NAME)
    return { said, text }
  })
  await step('switched on again, with the data that the test version had', async () => {
    await pressInMenu()
    const said = await warning('4-which-data')
    assert.match(said, /当前数据[^]*测试版数据（/)
    await agree({ then: true })
    await told(/22aaaaa.*已准备好/)
    assert.deepEqual(await running.inMain('return dialogs'), [], 'one window for both questions')
    await quit()
    assert.match((await open()).core, /22aaaaa/)
    assert.deepEqual(await projects(), ['First project', 'Second project'])
    assert.deepEqual(copies(), ['before'])
    return said
  })
  await step('the release of that number is out: back to it with all data', async () => {
    Object.assign(npm.kernels, { [number]: { ...changedKernelOf(first.kernel, number) } })
    Object.assign(npm.cores, { [number]: packageOf(repack(first.core.data, number)) })
    npm.latest = npm.latestCore = number
    await inPage('off')
    await agree()
    const text = await told(/已准备好/)
    await quit()
    assert.deepEqual(await open(), { core: number, kernel: number })
    assert.deepEqual(await projects(), ['First project', 'Second project'])
    await waitFor('the copies for the way back are gone', () => copies().length === 0, 30_000) // in the background
    return text
  })
  await step('the app quits while the warning is open, and nothing has changed', async () => {
    await pressInMenu()
    await warning()
    await quit()
    assert.equal(wants(), false)
    await open()
  })
  await step('a test version that does not run: the message has the way back, and the release opens with all data', async () => {
    const broken = { version: numbers('9.9.0', '33ccccc') }
    builds.core({ ...broken, data: repack(first.core.data, broken.version, CORE, breaks) })
    builds.kernel({ version: numbers('9.9.0', '33ddddd'), data: changedKernelOf(first.kernel, numbers('9.9.0', '33ddddd')).data })
    await pressInMenu()
    await agree()
    await told(/33ccccc.*已准备好/)
    await quit()
    await start({ answer: 3 })
    await waitFor('the button is pressed', () => existsSync(dialogFile), 120_000)
    await warning()
    assert.equal(wants(), true)
    // Without a yes the message is there again, and its button is pressed again, so there is another warning at once.
    await inWarning(`{ document.querySelector('#cancel').click(); 0 }`)
    await waitFor('the message is there again', () => readJson(dialogFile).length === 2, 10_000)
    // The app quits with the answer.
    await agree({ name: '5-does-not-run', isGone: () => waitFor('the release is wanted', () => !wants(), 10_000) })
    running.main.close() // Node does not end while a debugger looks on
    await waitFor('the app has quit', () => running.child.exitCode !== null, 30_000)
    const dialog = readJson(dialogFile)[0]
    assert.equal(dialog.buttons[3], '换回正式版')
    running.model.close()
    assert.deepEqual(copies(), ['before'])
    assert.equal(readJson(paths.testFile).test, false)
    await start()
    await waitFor('the release is there', () => nextRuntime(paths) === `${number}_${number}`, DOWNLOAD_MS)
    await running.connect(); await running.ready()
    assert.deepEqual(await projects(), ['First project', 'Second project'])
    await quit()
    return dialog
  })
  await step('no test version to download: the way back on the download page', async () => {
    writeFileSync(paths.testFile, '{"test":true}')
    writeFileSync(paths.againFile, '{}')
    builds.files.clear()
    await start()
    const press = () => waitFor('the button on the download page', () => inAppPage('/setup.html', `(() => { const button = document.querySelector('a[href$=":release"]'); button?.click(); return !!button })()`), 60_000)
    await press()
    await cancelWarning()
    assert.equal(wants(), true)
    await press()
    await agree()
    await waitFor('the release is there again', () => !wants() && !existsSync(paths.againFile), DOWNLOAD_MS)
    await running.connect(); await running.ready()
    assert.deepEqual(await projects(), ['First project', 'Second project'])
    await quit()
  })
} catch { failed = true } finally {
  if (running) {
    writeFileSync(join(results, 'app.log'), running.log()); writeFileSync(join(results, 'host.log'), running.hostLog())
    if (existsSync(paths.updateLog)) cpSync(paths.updateLog, join(results, 'update.log'))
    await running.stop({ keep: true }).catch(() => {})
  }
  npm.close(); builds.close()
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
}
process.exit(failed ? 1 : 0)

function packageOf(data) {
  const folder = mkdtempSync(join(temp, 'read-'))
  writeFileSync(join(folder, 'in.tgz'), data)
  return { manifest: JSON.parse(process.getBuiltinModule('node:child_process').execFileSync('tar', ['-xzOf', join(folder, 'in.tgz'), 'package/package.json'])), data }
}
/** A kernel says its version in its list of packages too. */
function changedKernelOf(build, version) {
  return packageOf(repack(build.data, version, KERNEL, (folder) => {
    const file = join(folder, 'kernel-lock.json')
    const lock = readJson(file)
    lock.version = lock.packages[''].version = version
    writeFileSync(file, JSON.stringify(lock))
    knowsAll(folder)
  }))
}
