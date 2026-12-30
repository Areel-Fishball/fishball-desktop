/**
 * Launches the packaged app the way a user would, but with a new, empty HOME: checks Fishball and Local Agents in
 * the real window, quits, and looks for anything left running. Three times. Needs `npm run package:mac` and
 * `npm run package:kernel` first.
 */
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { FIXTURE_HOME } from '@fishball-desktop/contract/fixtures'
import { APP_NAME, appPaths } from '../apps/desktop/src/paths.mjs'
import { detachedFrom, listProcesses, ownFolders, treeOf, withoutClients } from '../apps/desktop/src/processes.mjs'
import { APP_BUNDLE, MAC_PROGRAM } from './lib/app.mjs'
import { endTree, track } from './lib/cleanup.mjs'
import { giveKernel, installedKernel, pinnedKernel } from './lib/kernel-registry.mjs'
import { machOType } from './lib/signing.mjs'
import { checkTitlebar } from './lib/titlebar-check.mjs'

const run = promisify(execFile)
const RUNS = 3
const START_TIMEOUT_MS = 90_000
const QUIT_TIMEOUT_MS = 20_000
/** DSH would start its computer-use helper within this time after the page is up. `test/app` looks for longer. */
const HELPER_WATCH_MS = 5_000

async function waitFor(what, timeout, condition) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(200)) {
    const value = await condition()
    if (value) return value
  }
  throw new Error(`timed out: ${what}`)
}

/** The app's page, through Chromium's own debugging port. The app has no test hooks. */
async function openPage(userData) {
  const portFile = join(userData, 'DevToolsActivePort')
  const target = await waitFor('the host page is open', START_TIMEOUT_MS, async () => {
    if (!existsSync(portFile)) return undefined
    const port = readFileSync(portFile, 'utf8').split('\n')[0]
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json(), () => [])
    return targets.find((item) => item.type === 'page' && item.url.startsWith('http://127.0.0.1:'))
  })
  assert.doesNotMatch(target.url, /token/, 'no token in the page address')
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error('no debugging connection')) })
  const replies = new Map()
  socket.onmessage = ({ data }) => { const { id, ...reply } = JSON.parse(data); replies.get(id)?.(reply); replies.delete(id) }
  let last = 0
  const send = (method, params) => {
    const id = ++last
    const reply = new Promise((done) => replies.set(id, done))
    socket.send(JSON.stringify({ id, method, params }))
    return reply
  }
  return {
    async evaluate(expression) {
      return (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value
    },
    /** Lay the page out for another window size, or without one for the real size again. */
    async resize(width, height) {
      if (width) await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false })
      else await send('Emulation.clearDeviceMetricsOverride')
    },
    close: () => socket.close(),
  }
}

/** What the Quit menu item and the Dock do. */
const quit = (pid) => execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e',
  `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).terminate`])

/**
 * The helper programs of Chromium have no right to load the libraries of others. A trial signature has to give it to them, so this looks at
 * what they load: only what is in the app's Frameworks folder, which has one signature, and what is part of macOS.
 */
async function checkHelpers(processes) {
  const frameworks = join(realpathSync(APP_BUNDLE), 'Contents/Frameworks') + sep
  const helpers = processes.filter(({ path }) => path.startsWith(frameworks) && path.includes(' Helper'))
  const loaded = new Set()
  for (const { pid } of helpers) {
    // It fails for a process that has just ended.
    const { stdout } = await run('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'txt', '-Fn']).catch((error) => error)
    for (const [, path] of (stdout ?? '').matchAll(/^n(\/.*)$/gm)) if (existsSync(path) && machOType(path) !== undefined) loaded.add(path)
  }
  assert.ok([...loaded].some((path) => path.endsWith('/Electron Framework')), 'the helpers and what they load were seen')
  assert.deepEqual([...loaded].filter((path) => !path.startsWith(frameworks) && !/^\/(System|usr\/lib)\//.test(path)), [], 'the helpers load nothing of others')
  return helpers.length
}

const button = (text) => `[...document.querySelectorAll('button')].find((item) => item.innerText.trim() === ${JSON.stringify(text)})`

async function runOnce(number, folders) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-app-')))
  // The sessions of all four agents, so that the viewer has something to open.
  cpSync(FIXTURE_HOME, home, { recursive: true })
  const paths = appPaths({ HOME: home })
  await giveKernel(paths)
  const since = Math.floor(Date.now() / 1000) * 1000
  const started = Date.now()
  const child = spawn(MAC_PROGRAM, [
    '--remote-debugging-port=0',
    // The window may be behind others, where Chromium would slow the page down.
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '-AppleLanguages', '(en-US)',
  ], {
    // No developer tools on PATH, like an app started from the Finder.
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: process.env.TMPDIR ?? tmpdir(), HOME: home, DSH_AGENTS_HOME: join(home, 'agents'), FISHBALL_REGISTRY: 'http://127.0.0.1:9' },
    stdio: 'ignore',
  })
  track(child.pid, home)
  const exited = new Promise((done) => child.once('exit', (code, signal) => done(signal ?? code)))
  const seen = new Map()
  /** Everything of ours that is or was running, whoever its parent is by now. */
  const observe = async () => {
    const processes = await listProcesses()
    const ours = [...treeOf(processes, child.pid), ...detachedFrom(processes, folders, since)]
    for (const item of ours) seen.set(`${item.pid} ${item.started}`, item)
    return processes
  }
  try {
    const page = await openPage(paths.userData)
    await waitFor('Fishball is loaded', START_TIMEOUT_MS, () => page.evaluate(
      `document.documentElement.hasAttribute('data-fishball-page') && !!document.querySelector('[data-fishball-nav=fishball]')`))
    const seconds = ((Date.now() - started) / 1000).toFixed(1)
    await waitFor('Local Agents is open', START_TIMEOUT_MS, () => page.evaluate(
      `${button('Continue')}?.click(); ${button('Local Agents')}?.click(); !!document.querySelector('[data-slot=main] [data-plugin=fishball-local-agents], [data-fishball-local-agents]')`))
    assert.equal(await page.evaluate(`fetch('/api/local-agents/sessions').then((response) => response.status)`), 200)
    if (number === 1) {
      const layouts = await checkTitlebar(page, () => sleep(500))
      console.log(`ok   titlebar: every control is reachable in ${layouts.length} layouts`)
      const helpers = await checkHelpers(treeOf(await listProcesses(), child.pid))
      console.log(`ok   ${helpers} helper programs load only the app's own libraries and those of macOS`)
    }
    page.close()

    for (const end = Date.now() + HELPER_WATCH_MS; Date.now() < end; await sleep(200)) await observe()
    assert.deepEqual([...seen.values()].filter((item) => /cua/i.test(item.path)), [], 'computer use is off: no helper')

    quit(child.pid)
    const status = await Promise.race([exited, sleep(QUIT_TIMEOUT_MS, 'timeout', { ref: false })])
    assert.equal(status, 0, 'the app quits normally')

    const processes = await listProcesses()
    const candidates = [...seen.values()].filter((item) => processes.some((now) => now.pid === item.pid && now.started === item.started))
    const left = await withoutClients(candidates)
    assert.deepEqual(left, [], 'nothing is left running')
    assert.doesNotMatch(readFileSync(paths.hostLog, 'utf8'), /token=(?!\[hidden\])/, 'no token in the log')
    assert.deepEqual(readdirSync(join(home, 'Library', 'Application Support')), [APP_NAME], 'one data folder')
    const shared = candidates.length > 0 ? ', helper left to another DSH that uses it' : ''
    console.log(`ok   run ${number}: Fishball in ${seconds} s, Local Agents open, quit, ${seen.size} processes seen, none left${shared}`)
  } catch (error) {
    if (existsSync(paths.hostLog)) console.error(`host log:\n${readFileSync(paths.hostLog, 'utf8')}`)
    throw error
  } finally {
    if (child.exitCode === null && child.signalCode === null) await endTree(child.pid)
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

assert.ok(existsSync(APP_BUNDLE), 'run npm run package:mac first')
const folders = ownFolders(join(await installedKernel(pinnedKernel()), 'node_modules'))
// One after the other: runs at the same time would share the helper.
for (let number = 1; number <= RUNS; number++) await runOnce(number, folders)
