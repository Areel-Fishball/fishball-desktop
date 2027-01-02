/**
 * Newer versions of the app itself, which the kernel's updates in update-worker.mjs do not bring. Each release on GitHub, and the test release, has one small
 * list for each system, `app-<system>-<processor>.json`, made by scripts/list-app.mjs. It is a file at an address that stays, so GitHub's limits for
 * programs do not apply. A release without the list of this system has no news for it.
 *
 * Nothing is downloaded before the user asks for it, and nothing is installed before they ask once more, as the app ends for that:
 *   macOS     Electron's own updater takes the .zip, and only an app that is signed by the same team as this one. It replaces the app and starts it
 *   Windows   the setup, which has its own window. It asks this app to quit, replaces it, and offers to start it
 *   Linux     apt installs the .deb. The system asks for the password
 * The last two files must have the SHA-512 in the list. Where an app was not installed in that way, there is only the download page.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import semver from 'semver'
import { APP_NAME } from './paths.mjs'
import { fileTrouble, freeSpace, renameWithRetry } from './platform.mjs'
import { GITHUB, TAG } from './test-builds.mjs'
import { isExact, isTestVersion, onThisComputer } from './versions.mjs'

const FORMAT = 1
const ANSWER_TIMEOUT_MS = 20_000
/** A download may take long, but not stand still. */
const STILL_MS = 60_000
const MAX_BYTES = 1e9
/** So that the disk is not full afterwards. */
const MARGIN_BYTES = 0.5e9
const PKEXEC = '/usr/bin/pkexec'
const APT = '/usr/bin/apt-get'
/** pkexec's answer when the user closes the question for the password. */
const DISMISSED = 126

export const listName = (platform = process.platform, arch = process.arch) => `app-${platform}-${arch}.json`
/** Where to look. Tests have a place of their own, and one that only brings a registry must not reach GitHub. */
export const appBuildsUrl = (builds, registry) => onThisComputer(builds) ?? (onThisComputer(registry) ? undefined : GITHUB)

/** Why the search has no result: `offline`, `limit` or `broken`. */
class Trouble extends Error { constructor(kind, message = kind) { super(message); this.kind = kind } }
/** The file is not the one in the list. */
class WrongFile extends Error {}

/** @returns {Promise<{ version: string, build: string, file: string, integrity: string, size: number, folder: string } | undefined>} undefined when there is nothing for this system */
async function readOffer({ fetch, base, test, platform, arch }) {
  const releases = `${base}fishball-desktop/releases/`
  const url = `${releases}${test ? `download/${TAG}` : 'latest/download'}/${listName(platform, arch)}`
  const response = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS) })
    .catch((error) => { throw new Trouble('offline', error.message) })
  if (response.status === 404) return undefined
  if (!response.ok) throw new Trouble([403, 429].includes(response.status) ? 'limit' : 'broken', `GitHub answered ${response.status}`)
  const { format, version, build, file, integrity, size } = await response.json().catch(() => undefined) ?? {}
  const isGood = format === FORMAT && isExact(version) && (test ? isTestVersion(version) : !semver.prerelease(version)) && /^[\da-f]{16}$/.test(build)
    && /^\w[\w.-]*$/.test(file) && /^sha512-[\w+/]+=*$/.test(integrity) && size > 0 && size <= MAX_BYTES
  if (!isGood) throw new Trouble('broken', 'the list cannot be read')
  return { version, build, file, integrity, size, folder: `${releases}download/${test ? TAG : `v${version}`}/` }
}

async function hasHash(path, integrity) {
  if (!existsSync(path)) return false
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return `sha512-${hash.digest('base64')}` === integrity
}

/** Whether this app is where its installer puts it, and the system can do the same again. */
const FITS = {
  darwin: (folder) => folder.includes('.app/Contents/'),
  win32: (folder, env) => folder.toLowerCase().startsWith(win32.join(env.LOCALAPPDATA ?? '', 'Programs', APP_NAME, '\\').toLowerCase()),
  linux: (folder, _env, exists) => folder.startsWith(`/opt/${APP_NAME}/`) && [PKEXEC, APT].every((path) => exists(path)),
}

/**
 * @typedef {{ kind: 'none' | 'current' | 'offline' | 'limit' | 'broken' }
 *   | { kind: 'available' | 'downloading' | 'ready' | 'installing', version: string }
 *   | { kind: 'download' | 'install' | 'package' | 'space' | 'folder', version: string, folder?: string }} AppStatus the last line: what went wrong after the user asked
 *
 * @param {object} options
 * @param {Pick<typeof import('electron'), 'app' | 'autoUpdater' | 'session'>} options.electron
 * @param {string} options.build this build of the app
 * @param {string} [options.base] from `appBuildsUrl`
 * @param {() => boolean} options.wantsTest whether test versions count too
 * @param {() => void} [options.onChange]
 */
export function createAppUpdate({ electron: { app, autoUpdater, session }, paths, appFolder, build, base, wantsTest, onChange = () => {}, platform = process.platform, arch = process.arch, env = process.env, run = promisify(execFile), start = spawn, exists = existsSync }) {
  /** @type {AppStatus | undefined} */
  let status
  let offer
  let looking
  /** Another one after the user has changed the kind of versions: what was under way then counts for nothing. */
  let round = {}
  let abort
  const isBusy = () => ['downloading', 'ready', 'installing'].includes(status?.kind)
  const set = (next) => { status = next; onChange() }
  const log = (error) => console.error(`the update of the app: ${error.message}`)
  const fileOf = ({ file }) => join(paths.appDownloads, file)

  /** The newest that is newer than this app. With test versions a release counts as well, as not every system has a file in the test release. */
  async function search() {
    const fetch = (...args) => session.defaultSession.fetch(...args)
    const answers = await Promise.allSettled((wantsTest() ? [true, false] : [false]).map((test) => readOffer({ fetch, base, test, platform, arch })))
    const offers = answers.flatMap(({ value }) => (value ? [value] : []))
    // The test release is built at every push, and most change only what the kernel brings.
    const news = offers.filter(({ version, build: other }) => semver.gt(version, app.getVersion()) && !(isTestVersion(version) && other === build))
    const failed = answers.find(({ status: how }) => how === 'rejected')
    if (news.length === 0 && failed) throw failed.reason
    return { newest: news.sort((a, b) => semver.rcompare(a.version, b.version))[0], isListed: offers.length > 0 }
  }

  /** @returns {Promise<AppStatus | undefined>} never fails: what went wrong is the status */
  async function look() {
    if (isBusy()) return status
    if (looking) return looking
    const mine = round
    const now = looking = (async () => {
      let next
      let newest
      try {
        const found = base ? await search() : { isListed: false }
        newest = found.newest
        next = newest ? { kind: 'available', version: newest.version } : { kind: found.isListed ? 'current' : 'none' }
      } catch (error) {
        log(error)
        next = { kind: error.kind ?? 'broken' }
      }
      if (mine !== round || isBusy()) return status
      offer = newest
      tidy()
      set(next)
      return next
    })()
    try { return await now } finally { if (looking === now) looking = undefined }
  }

  /** Leaves only the file that is on offer now. */
  function tidy() {
    try {
      for (const name of existsSync(paths.appDownloads) ? readdirSync(paths.appDownloads) : []) if (name !== offer?.file) rmSync(join(paths.appDownloads, name), { recursive: true, force: true })
    } catch (error) { log(error) } // Windows keeps a setup that still runs
  }

  async function fetchFile({ file, folder, integrity, size }) {
    const target = fileOf({ file })
    if (await hasHash(target, integrity)) return
    if (freeSpace(paths.root) < size + MARGIN_BYTES) throw Object.assign(new Error('the disk is full'), { code: 'ENOSPC' })
    mkdirSync(paths.appDownloads, { recursive: true, mode: 0o700 })
    const partial = `${target}.partial`
    const own = abort = new AbortController()
    const timer = setTimeout(() => own.abort(new Error('the download stands still')), STILL_MS)
    try {
      const response = await session.defaultSession.fetch(folder + file, { cache: 'no-store', credentials: 'omit', signal: own.signal })
      if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${file}`)
      const hash = createHash('sha512')
      let bytes = 0
      await pipeline(Readable.fromWeb(response.body), async function* (chunks) {
        for await (const chunk of chunks) {
          timer.refresh()
          bytes += chunk.length
          if (bytes > size) throw new WrongFile(`${file} is larger than its list says`)
          hash.update(chunk)
          yield chunk
        }
      }, createWriteStream(partial, { mode: 0o600 }), { signal: own.signal })
      if (`sha512-${hash.digest('base64')}` !== integrity) throw new WrongFile(`${file} is not the one in its list`)
      renameWithRetry(partial, target)
    } catch (error) {
      rmSync(partial, { force: true })
      throw error
    } finally { clearTimeout(timer) }
  }
  /** Downloads the app and checks that it is signed as this one is. The list is an answer that it understands: it has the address of the .zip. */
  const fetchForMac = ({ folder }) => new Promise((done, fail) => {
    const clear = () => { autoUpdater.off('update-downloaded', onDone); autoUpdater.off('update-not-available', onNone); autoUpdater.off('error', onError) }
    const onDone = () => { clear(); done() }
    const onNone = () => { clear(); fail(new Error('there is no update any more')) }
    const onError = (error) => { clear(); fail(error) }
    autoUpdater.on('update-downloaded', onDone).on('update-not-available', onNone).on('error', onError)
    try { autoUpdater.setFeedURL({ url: folder + listName(platform, arch) }); autoUpdater.checkForUpdates() } catch (error) { onError(error) }
  })

  const canInstall = () => FITS[platform]?.(appFolder, env, exists) ?? false
  async function download() {
    if (status?.kind !== 'available' || !canInstall()) return
    const mine = round
    set({ kind: 'downloading', version: offer.version })
    // The notice may have been there for days, and a test release is replaced at every push. Without an answer the download says itself what is wrong.
    const newest = await search().then((found) => found.newest, log)
    if (mine !== round) return
    if (newest) { offer = newest; tidy() }
    const { version } = offer
    if (version !== status.version) set({ kind: 'downloading', version })
    let next = { kind: 'ready', version }
    try { await (platform === 'darwin' ? fetchForMac(offer) : fetchFile(offer)) } catch (error) {
      if (mine === round) log(error)
      next = { kind: error instanceof WrongFile ? 'package' : fileTrouble(error) ?? 'download', version, folder: paths.root }
    }
    if (mine === round) set(next)
  }

  async function install() {
    if (status?.kind !== 'ready') return
    const { version } = status
    set({ kind: 'installing', version })
    try {
      // It ends this app, so only trouble comes back. By then `main.mjs` has let go of the window.
      if (platform === 'darwin') await new Promise((_done, fail) => { autoUpdater.once('error', fail); autoUpdater.quitAndInstall() })
      const file = fileOf(offer)
      if (!await hasHash(file, offer.integrity)) throw new WrongFile(`${offer.file} has changed`)
      if (platform === 'win32') {
        const child = start(file, [], { detached: true, stdio: 'ignore' })
        await new Promise((done, fail) => { child.once('spawn', done); child.once('error', fail) })
        child.unref()
        return app.quit()
      }
      await run(PKEXEC, [APT, 'install', '-y', file])
      app.relaunch()
      app.quit()
    } catch (error) {
      if (error.code === DISMISSED) return set({ kind: 'ready', version })
      log(error)
      set({ kind: 'install', version })
      if (platform === 'darwin') { app.relaunch(); app.quit() }
    }
  }

  return {
    look, download, install, canInstall,
    get status() { return status },
    /** The user wants the other kind of versions now. */
    reset() { round = {}; abort?.abort(); looking = status = offer = undefined },
    stop() { round = {}; abort?.abort() },
  }
}
