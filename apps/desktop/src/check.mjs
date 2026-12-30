/**
 * Proves that a kernel works with this app before a user gets it: in a temporary home, with this process's own Node. The kernel looks at
 * its own inside, see `kernel/compose.mjs`. The app does not rely on that alone for the login and for computer use.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { startHost } from './host.mjs'
import { temporaryHome } from './platform.mjs'
import { appPaths } from './paths.mjs'
import { detachedFrom, listProcesses, ownFolders, treeOf } from './processes.mjs'
import { HOST } from './runtimes.mjs'
import { UnfitKernel } from './versions.mjs'

/** The kernel composes its profile first, which macOS can make slow for files that it has never seen. */
const BOOT_TIMEOUT_MS = 360_000
const ANSWER_TIMEOUT_MS = 60_000
/** DSH would start its computer-use helper within this time. */
const HELPER_WATCH_MS = 10_000
const COMPUTER_USE = /(^|[/_-])(cua|computer[ _-]?use)([/_-]|$)/i

const fail = (message) => { throw new UnfitKernel(message) }
const report = (problems) => { if (!Array.isArray(problems)) fail('the kernel gave no answer about itself'); if (problems.length > 0) fail(problems.slice(0, 5).join('; ')) }

const within = (promise, ms, what) => Promise.race([
  promise, sleep(ms, undefined, { ref: false }).then(() => fail(`no answer in ${ms / 1000} s: ${what}`)),
])

/**
 * @param {object} options
 * @param {string} options.app the shell's folder
 * @param {string} options.folder the kernel's folder
 * @param {(stop: () => Promise<void>) => void} [options.onStart] gets a function that ends the check early
 */
export async function checkKernel({ app, folder: given, onStart = () => {}, log = () => {} }) {
  const folder = realpathSync(given)
  const packages = join(folder, 'node_modules')
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-check-')))
  const home = join(temp, 'home')
  const env = { ...temporaryHome(home), TMPDIR: tmpdir(), DSH_AGENTS_HOME: join(temp, 'agents') }
  const paths = appPaths(env)
  let host
  const stop = async () => {
    await host?.stop()
    // On Windows something may still have a file open for a moment. What stays is in the system's temporary folder, and says nothing
    // about the kernel.
    await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch((error) => log(`${error.code}: the temporary home was not removed`))
  }
  onStart(stop)
  try {
    mkdirSync(paths.dshHome, { recursive: true })
    const since = Math.floor(Date.now() / 1000) * 1000
    host = await startHost({ entry: join(folder, HOST), packages, app, paths, env, check: true, bootTimeoutMs: BOOT_TIMEOUT_MS })
    // It speaks before it is up only when something is wrong.
    const early = once(host.child, 'message').then(([message]) => message)
    const url = await Promise.race([host.ready, early.then(({ problems }) => { report(problems); fail('the kernel stopped its check') })])
      .catch(async (error) => { if (error instanceof UnfitKernel) throw error; report((await Promise.race([early, sleep(100)]))?.problems ?? [error.message]) })
    const started = Date.now()
    host.child.send('fishball-check')
    const { problems, route, page: wanted } = await within(early, ANSWER_TIMEOUT_MS, 'the kernel about itself')
    report(problems)
    if (typeof route !== 'string' || !route.startsWith('/') || !Array.isArray(wanted)) fail('the kernel gave no usable answer about itself')
    log('the kernel finds nothing wrong')

    const { origin } = new URL(url)
    const get = (address, options) => within(fetch(address, options), ANSWER_TIMEOUT_MS, 'the host').catch((error) => fail(error.message))
    const login = await get(url, { redirect: 'manual' })
    const headers = { cookie: login.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ') }
    if ((await get(origin + route)).status !== 401) fail('the host answers without a login')
    const { status } = await get(origin + route, { headers })
    if (status !== 200) fail(`${route} answers ${status}`)
    const page = await (await get(origin, { headers })).text()
    report(wanted.filter((name) => !page.includes(name)).map((name) => `the page does not load ${name}`))
    log('the host answers')

    await sleep(Math.max(0, started + HELPER_WATCH_MS - Date.now()))
    const processes = await listProcesses()
    const ours = [...treeOf(processes, host.child.pid), ...detachedFrom(processes, ownFolders(packages), since)]
    report(ours.filter((item) => COMPUTER_USE.test(item.path)).map(() => 'the computer-use helper is running'))
    log('computer use is off')
  } catch (error) {
    // Its home is temporary, so there is nothing of the user's in here.
    if (existsSync(paths.hostLog)) log(`host log:\n${readFileSync(paths.hostLog, 'utf8').split('\n').slice(-30).join('\n')}`)
    throw error
  } finally {
    await stop()
  }
}
