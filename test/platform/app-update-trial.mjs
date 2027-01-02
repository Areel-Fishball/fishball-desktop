/**
 * A newer version of the app itself on Linux, with the real installer: the notice, the download, a file that is not the right one, the password that the
 * user does not give, apt, and the new app with a newer Fishball. Needs `npm run package:linux`, `npm run package:kernel`, a display (Xvfb is enough) and root.
 * It installs and removes the app in /opt, so only on a computer that is thrown away. Places on this computer stand in for npm and GitHub, and a script
 * for pkexec: whether a real desktop asks for the password is not tried here.
 *
 *   node test/platform/app-update-trial.mjs <folder for the results>
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { FIXTURE_HOME } from '@fishball-desktop/contract/fixtures'
import { listName } from '../../apps/desktop/src/app-update.mjs'
import { APP_NAME, appPaths, PRODUCT_NAME } from '../../apps/desktop/src/paths.mjs'
import { nextRuntime, readJson } from '../../apps/desktop/src/runtimes.mjs'
import { startApp, waitFor } from '../../packages/fishball-notifications/test/real-app.mjs'
import { buildId, downloadFile, shellVersion } from '../../scripts/lib/app.mjs'
import { endTree } from '../../scripts/lib/cleanup.mjs'
import { changedCore, kernelRegistry, packedPair, pinnedCore, pinnedKernel } from '../../scripts/lib/kernel-registry.mjs'
import { integrityOf } from '../../scripts/lib/packages.mjs'

const PKEXEC = '/usr/bin/pkexec'
const INSTALLED = `/opt/${APP_NAME}`
if (process.platform !== 'linux' || process.getuid() !== 0) throw new Error('This needs Linux and root.')
if (existsSync(PKEXEC) || existsSync(INSTALLED)) throw new Error('This is somebody\'s computer: it has pkexec, or the app. Run this only on one that is thrown away.')
const results = resolve(process.argv[2] ?? 'dist/trial-app-update')
mkdirSync(results, { recursive: true })
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-app-update-')))
const home = join(temp, 'home')
const paths = appPaths({ HOME: home })
const NEXT = '9.9.0'
const NEXT_CORE = pinnedCore().replace(/\.\d+$/, '.99')
const deb = (file) => execFileSync('dpkg-deb', ['-f', file, 'Version'], { encoding: 'utf8' }).trim()
const installed = () => execFileSync('dpkg-query', ['-W', '-f', '${Version}', APP_NAME], { encoding: 'utf8' })
const passwordFile = join(temp, 'password')
const askedFile = join(temp, 'asked')

/** The .deb of this checkout with another version. */
function newer() {
  const folder = join(temp, 'deb')
  execFileSync('dpkg-deb', ['-R', downloadFile('amd64.deb'), folder])
  const manifest = join(folder, 'opt', APP_NAME, 'resources/app/package.json')
  writeFileSync(manifest, JSON.stringify({ ...readJson(manifest), version: NEXT, build: '0123456789abcdef' }))
  const control = join(folder, 'DEBIAN/control')
  writeFileSync(control, readFileSync(control, 'utf8').replace(/^Version: .*$/m, `Version: ${NEXT}`))
  const file = join(temp, `Fishball-Desktop-${NEXT}-amd64.deb`)
  execFileSync('dpkg-deb', ['--root-owner-group', '-Zgzip', '-z1', '-b', folder, file], { stdio: 'pipe' })
  rmSync(folder, { recursive: true, force: true })
  return file
}
async function github() {
  const files = new Map()
  const asked = []
  const server = createServer((request, response) => {
    const [, moved, path] = /^(\/moved)?(.*)$/.exec(request.url)
    if (!moved) asked.push(path)
    if (!files.has(path)) { response.writeHead(404); return response.end() }
    response.writeHead(moved ? 200 : 302, moved ? {} : { location: `/moved${path}` })
    response.end(moved ? files.get(path) : '')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return {
    url: `http://127.0.0.1:${server.address().port}`, asked,
    put(file, integrity) {
      const data = readFileSync(file)
      const name = file.split('/').at(-1)
      const releases = '/fishball-desktop/releases/'
      files.set(`${releases}download/v${NEXT}/${name}`, data)
      files.set(`${releases}latest/download/${listName()}`, JSON.stringify({ format: 1, version: NEXT, build: '0123456789abcdef', file: name, integrity: integrity ?? integrityOf(data), size: data.length }))
    },
    close: () => { server.closeAllConnections(); server.close() },
  }
}

const log = []
async function step(name, run) {
  const started = Date.now()
  const entry = { name, ok: false }
  log.push(entry)
  try { entry.detail = await run(); entry.ok = true } catch (error) { entry.error = String(error.stack ?? error); throw error } finally {
    entry.seconds = Math.round((Date.now() - started) / 100) / 10
    writeFileSync(join(results, 'result.json'), JSON.stringify(log, null, 2) + '\n')
    console.log(`${entry.ok ? 'ok  ' : 'FAIL'}  ${name} (${entry.seconds} s)${entry.detail ? `: ${JSON.stringify(entry.detail)}` : ''}${entry.error ? `\n${entry.error}` : ''}`)
  }
}
/** The whole screen: a notice is no part of the page. */
const picture = async (name) => { await sleep(700); try { execFileSync('import', ['-window', 'root', join(results, `${name}.png`)], { stdio: 'ignore' }) } catch { console.log('no picture') } }

const npm = await kernelRegistry(packedPair())
const site = await github()
let app
let relaunched
const inNotice = (source) => app.inMain(`const page = electron.webContents.getAllWebContents().find((item) => item.getURL().startsWith('data:')); return page && !page.isLoading() ? page.executeJavaScript(${JSON.stringify(source)}) : undefined`)
const notice = () => inNotice('[document.querySelector("[role=status]").innerText, ...[...document.querySelectorAll("a")].map((link) => link.innerText)]')
/** The notice goes with the click, and then its page has no answer any more. */
const press = () => app.inMain(`const page = electron.webContents.getAllWebContents().find((item) => item.getURL().startsWith('data:')); setTimeout(() => page.executeJavaScript('document.querySelector("a.main").click()'), 500)`)
/** Whether the notice can be seen. */
const isSeen = () => app.inMain(`return electron.BrowserWindow.getAllWindows()[0].contentView.children.find((view) => view.webContents?.getURL().startsWith('data:'))?.getVisible()`)
const told = (pattern) => waitFor(String(pattern), async () => { const words = await notice(); return pattern.test(words?.[0] ?? '') && words }, 120_000)
const checkInMenu = async () => {
  await app.inMain(`globalThis.dialogs = []; electron.Menu.getApplicationMenu().items[0].submenu.items.find((item) => /检查更新/.test(item.label)).click()`)
  return waitFor('the dialog', () => app.inMain('return dialogs[0]'), 120_000)
}
/** The app's main process, without its helpers. Chromium writes its arguments anew, with spaces between them. */
const running = () => readdirSync('/proc').filter((pid) => /^\d+$/.test(pid)).map(Number).filter((pid) => {
  try { return readlinkSync(`/proc/${pid}/exe`) === join(INSTALLED, APP_NAME) && /^\S+[ \0]--remote-debugging-port/.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8')) } catch { return false }
})

let failed = false
try {
  cpSync(FIXTURE_HOME, home, { recursive: true })
  const file = newer()
  const env = { FISHBALL_REGISTRY: npm.url, FISHBALL_TEST_BUILDS: site.url, DISPLAY: process.env.DISPLAY, ...process.env.XAUTHORITY && { XAUTHORITY: process.env.XAUTHORITY } }
  await step('the app is installed, and with nothing newer it says so only when asked', async () => {
    execFileSync('apt-get', ['install', '-y', downloadFile('amd64.deb')], { stdio: 'pipe', env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' } })
    writeFileSync(PKEXEC, `#!/bin/sh\necho "$@" >> ${askedFile}\n[ -e ${passwordFile} ] || exit 126\nexec "$@"\n`, { mode: 0o755 })
    const bundle = join(temp, 'bundle')
    mkdirSync(join(bundle, 'Contents/MacOS'), { recursive: true })
    symlinkSync(join(INSTALLED, APP_NAME), join(bundle, 'Contents/MacOS', PRODUCT_NAME))
    symlinkSync(join(INSTALLED, 'resources'), join(bundle, 'Contents/Resources'))
    app = await startApp({ home, kernel: false, language: 'zh-CN', bundle, args: ['--no-sandbox', '--disable-gpu'], env })
    await app.connectMain()
    // On a slow computer the debugger is there before Electron is.
    await waitFor('Electron', () => app.inMain('return true').catch(() => false))
    await app.inMain(`globalThis.dialogs = []; electron.dialog.showMessageBox = async (...args) => { const options = args.at(-1); dialogs.push({ message: options.message, detail: options.detail, buttons: options.buttons }); return { response: options.cancelId } }`)
    await waitFor('a kernel is there', () => existsSync(paths.currentFile) || app.child.exitCode !== null, 120_000)
    await app.connect(); await app.ready()
    await waitFor('the search after the start', () => site.asked.length > 0, 30_000)
    await sleep(3_000)
    assert.equal(await notice(), undefined)
    const dialog = await checkInMenu()
    assert.match(dialog.detail, /已是最新版本\n\nFishball Desktop \S+\n暂无此系统的安装包/)
    return dialog
  })
  await step('a newer app and a newer Fishball: the dialog names both, and there is one notice', async () => {
    npm.cores[NEXT_CORE] = changedCore(NEXT_CORE); npm.latestCore = NEXT_CORE
    site.put(file, integrityOf(Buffer.from('another file')))
    const dialog = await checkInMenu()
    assert.match(dialog.detail, new RegExp(`可更新至 ${NEXT}`))
    const words = await told(/^可更新：/)
    assert.deepEqual(words.slice(1), ['稍后', '下载更新'])
    await picture('1-both')
    return { dialog, words }
  })
  await step('a download that is not the file in the list is thrown away', async () => {
    await press()
    const words = await told(/检查失败/)
    assert.equal(words[2], '打开下载页')
    assert.deepEqual(readdirSync(paths.appDownloads), [])
    return words
  })
  await step('asked again with the right file: it is downloaded, and nothing is installed yet', async () => {
    site.put(file)
    const dialog = await checkInMenu()
    assert.equal(dialog.buttons[0], '下载更新')
    await app.inPage(`return window.fishballDesktop.testVersion.state('download')`)
    const words = await told(/已下载/)
    assert.equal(words[2], '重新启动以应用更新')
    assert.equal(installed(), deb(downloadFile('amd64.deb')))
    assert.ok(!existsSync(askedFile))
    await picture('2-downloaded')
    return words
  })
  await step('the settings show both, with the same step, and the notice waits until they are closed', async () => {
    assert.equal(await isSeen(), true)
    await app.inPage(`document.querySelector('[aria-label="设置"], [aria-label="Settings"]').click()`)
    const text = await waitFor('the developer options', () => app.inPage(`const row = document.querySelector('[data-fishball-test-version]'); row?.scrollIntoView(); return row?.innerText`), 10_000)
    assert.match(text, /Fishball Desktop \S+ · \S+ 已下载/)
    assert.match(text, /重新启动以应用更新/)
    await waitFor('the notice is out of the way', async () => await isSeen() === false, 5_000)
    await picture('3-settings')
    await app.inPage(`document.querySelector('[role=dialog] button[class*=close]').click()`)
    await waitFor('the notice is there again', isSeen, 5_000)
    assert.match((await notice())[0], /已下载/)
    return text
  })
  await step('the user closes the question for the password: everything stays as it is', async () => {
    await press()
    await waitFor('pkexec was asked', () => existsSync(askedFile))
    const words = await told(/已下载/)
    assert.equal(installed(), deb(downloadFile('amd64.deb')))
    return words
  })
  await step('with the password the new app is installed and starts, with the newer Fishball', async () => {
    writeFileSync(passwordFile, '')
    const old = app.child.pid
    await press()
    // Node does not end while a debugger looks on.
    app.page.close(); app.main.close()
    await waitFor('the old app has quit', () => app.child.exitCode !== null, 90_000)
    assert.equal(installed(), NEXT)
    const portFile = join(paths.userData, 'DevToolsActivePort');
    [relaunched] = await waitFor('the new app runs', () => { const found = running().filter((pid) => pid !== old); return found.length > 0 && found }, 30_000)
    const state = await waitFor('its page', async () => {
      const port = existsSync(portFile) && readFileSync(portFile, 'utf8').split('\n')[0]
      const targets = port ? await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2_000) }).then((response) => response.json(), () => []) : []
      const target = targets.find((item) => item.type === 'page' && item.url.startsWith('http://127.0.0.1:'))
      if (!target) return undefined
      const socket = new WebSocket(target.webSocketDebuggerUrl)
      await new Promise((done) => { socket.onopen = done; socket.onerror = done })
      const answer = new Promise((done) => { socket.onmessage = ({ data }) => done(JSON.parse(data).result?.result?.value) })
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'window.fishballDesktop?.testVersion.state()', awaitPromise: true, returnByValue: true } }))
      const value = await Promise.race([answer, sleep(3_000)])
      socket.close()
      return value?.app?.text === '已是最新版本' && value.text && value
    }, 90_000)
    assert.match(state.app.version, new RegExp(NEXT))
    assert.match(state.version, new RegExp(NEXT_CORE))
    assert.equal(nextRuntime(paths), `${NEXT_CORE}_${pinnedKernel()}`)
    assert.deepEqual(readdirSync(paths.appDownloads), [], 'the installer is not kept')
    await picture('4-new-app')
    return { state, build: { before: buildId('linux'), version: shellVersion() } }
  })
} catch { failed = true } finally {
  if (app) writeFileSync(join(results, 'app.log'), app.log())
  if (existsSync(paths.updateLog)) cpSync(paths.updateLog, join(results, 'update.log'))
  if (relaunched) await endTree(relaunched, 5_000).catch(() => {})
  await app?.stop({ keep: true }).catch(() => {})
  rmSync(PKEXEC, { force: true })
  try { execFileSync('apt-get', ['purge', '-y', APP_NAME], { stdio: 'ignore' }) } catch { /* was not installed */ }
  npm.close(); site.close()
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
}
process.exit(failed ? 1 : 0)
