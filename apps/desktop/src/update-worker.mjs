/**
 * Looks for a kernel and its fishball-core on npm, and downloads and checks them as one. The app runs this file with its own binary as plain Node
 * (ELECTRON_RUN_AS_NODE), one at a time, and hears the result over IPC. What it does is in FISHBALL_UPDATE:
 *
 *   update   a newer kernel or core than the one that runs. Only the newest, as there is one that works
 *   first    any, because there is none on this computer: the newest, or else with the core or the kernel before it
 *   again    the same, and not one that is already there: the user wants it downloaded once more
 *
 * With `builds` it takes test versions from GitHub in place of releases, see test-version.mjs. There is only ever one of them.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statfsSync } from 'node:fs'
import { setPriority } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { checkKernel } from './check.mjs'
import { fetchCore, fetchKernel, installKernel, tidyCache } from './installer.mjs'
import { appPaths } from './paths.mjs'
import { fileTrouble } from './platform.mjs'
import { dataRuntime, findRuntime, markVerified, nextRuntime, PARTIAL, publish, readFailed, setCurrent, setFailed } from './runtimes.mjs'
import { currentTestBuild } from './test-builds.mjs'
import { dataFor, sizeOfData } from './test-version.mjs'
import { CORE, isAsNew, isNewer, isTest, KERNEL, NeedsNewerApp, pairId, partsOf, selectPairs, UnfitKernel } from './versions.mjs'

/** npm answers quickly or not at all. */
const ANSWER_TIMEOUT_MS = 20_000
/** For the two packages themselves, before its list says how much more there is. */
const KERNEL_BYTES = 50e6
/** Without that number: a kernel takes about 0.8 GB, and its download another 0.25 GB. */
const UNKNOWN = { download: 0.25e9, installed: 1e9 }
/** For the check, and so that the disk is not full afterwards. */
const MARGIN_BYTES = 0.5e9
/** Trouble with the packages themselves, so another download would end the same way. */
const PACKAGE_ERRORS = new Set(['EINTEGRITY', 'E404', 'EALLOWGIT', 'EALLOWREMOTE', 'EALLOWFILE', 'EALLOWDIRECTORY'])

/** `changesMs`: GitHub puts up the files of a new test build one after the other, and this is how long that may take. */
const { app, registry, builds, active, build, mode, force, changesMs = 60_000 } = JSON.parse(process.env.FISHBALL_UPDATE)
const paths = appPaths()
const log = (text) => console.log(`${new Date().toISOString()} ${text}`)
/** Without the app nobody is there to hear it. */
const tell = (message) => { if (process.connected) process.send(message, () => {}) }

// The app is gone or quits: stop the host that is being checked. What was downloaded is used by the next try.
let stopCheck
let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  await stopCheck?.().catch(() => {})
  process.exit(1)
}
process.on('disconnect', stop)
process.on('SIGTERM', stop)
// The user is working meanwhile, except at a first start.
if (mode === 'update') setPriority(10)

/** A result that ends the search, as opposed to trouble that is thrown. */
class Result extends Error { constructor(status) { super(status.kind); this.status = status } }

async function metadata(name) {
  const response = await fetch(registry + name, {
    headers: { accept: 'application/vnd.npm.install-v1+json' }, redirect: 'error', signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`the registry answered ${response.status} for ${name}`)
  return response.json()
}

function needSpace(needed, version) {
  const { bavail, bsize } = statfsSync(paths.root)
  const free = bavail * bsize
  if (free < needed) throw new Result({ kind: 'space', version, needed, free })
}

const check = (folder) => checkKernel({ app, folder, log, onStart: (end) => { stopCheck = end } })

/** Installs into a partial folder, checks it there and only then gives it its name. */
async function stage(id, dists) {
  const { core, kernel } = partsOf(id)
  // A short name: on Windows some programs still refuse a path of more than 260 characters.
  const folder = mkdtempSync(join(paths.runtimes, PARTIAL))
  const cache = paths.downloads
  try {
    needSpace(KERNEL_BYTES + MARGIN_BYTES, id)
    const { lock, sizes = UNKNOWN, cached } = await fetchKernel({ folder, version: kernel, dist: dists.kernel, registry, cache })
    await fetchCore({ folder, version: core, dist: dists.core, registry, cache })
    // The first start of a test version makes a copy of the data.
    const copy = isTest(id) && !isTest(dataRuntime(paths)) ? await sizeOfData(paths) : 0
    needSpace(sizes.installed + Math.max(0, sizes.download - cached) + copy + MARGIN_BYTES, id)
    const total = sizes.download
    await installKernel({ folder, lock, registry, cache, log, onProgress: (done) => tell({ kind: 'downloading', version: id, done: Math.min(done, total), total }) })
    log('installed')
    tell({ kind: 'checking', version: id })
    await check(folder)
    markVerified(folder, id)
    publish(paths, folder, id)
    // Only space is at stake.
    await tidyCache(cache, lock, Object.values(dists)).catch((error) => log(`the downloads were not tidied: ${error.message}`))
  } finally {
    if (!stopping) rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
  }
}

/** @returns {Promise<{ kind: 'unfit' | 'shell' | 'package', version: string } | undefined>} what is wrong with this kernel */
async function prepare(version, dists) {
  try {
    const ready = mode !== 'again' && findRuntime(paths, version)
    if (ready) { tell({ kind: 'checking', version }); await check(ready.folder) } else await stage(version, dists)
  } catch (error) {
    const reason = error instanceof NeedsNewerApp ? 'shell' : error instanceof UnfitKernel ? 'unfit' : PACKAGE_ERRORS.has(error.code) ? 'package' : undefined
    if (!reason || stopping) throw error
    log(`${version}: ${error.message}`)
    // A new copy of a kernel that is here says nothing about that one, and the user may want to keep it.
    if (mode !== 'again' || !findRuntime(paths, version)) setFailed(paths, build, version, reason)
    return { kind: reason, version }
  }
  setFailed(paths, build, version, undefined)
  return undefined
}

/** At a first start: the newest, and in case one of the two in it is bad, the next one without that core and the next without that kernel. */
function firstTries(usable) {
  const [newest] = usable
  if (!newest) return []
  const { core, kernel } = partsOf(newest)
  const next = [usable.find((id) => partsOf(id).core !== core && partsOf(id).kernel === kernel), usable.find((id) => partsOf(id).kernel !== kernel)]
  return [newest, ...next.filter(Boolean)]
}

/** What there is to choose from: releases on npm, or the one test version on GitHub. */
async function offered() {
  if (builds) {
    const test = await currentTestBuild(builds)
    const id = test && pairId(test.core, test.kernel)
    return { usable: id && isTest(id) ? [id] : [], distsOf: () => test.dists }
  }
  const [kernels, cores] = await Promise.all([metadata(KERNEL), metadata(CORE)])
  const { usable, shell } = selectPairs(kernels, cores, process.versions.node)
  return { usable, shell, distsOf: (id) => { const { core, kernel } = partsOf(id); return { kernel: kernels.versions[kernel].dist, core: cores.versions[core].dist } } }
}

/** The newest that may take the place of the one that runs. Another test version is always the next one, as a change can also be taken back. */
function nextOf(usable) {
  if (isTest(active) !== Boolean(builds)) return usable[0]
  if (builds) return usable[0] === active ? undefined : usable[0]
  const version = usable.find((id) => isAsNew(id, active))
  return version && isNewer(version, active) ? version : undefined
}

async function update() {
  mkdirSync(paths.runtimes, { recursive: true, mode: 0o700 })
  const offer = await offered()
  const { shell, distsOf } = offer
  // A kernel that is older than the user's data may not be able to read it.
  const usable = offer.usable.filter((id) => dataFor(paths, id))
  const none = () => ({ kind: builds ? 'none' : 'unread' })
  const failed = readFailed(paths, build)
  if (mode === 'update') {
    const version = nextOf(usable)
    if (!version) {
      if (shell) return { kind: 'shell', version: shell }
      if (usable.length === 0 && (builds || isTest(active))) return none()
      return { kind: 'current' }
    }
    if (nextRuntime(paths) === version && findRuntime(paths, version) && !failed[version]) return { kind: 'staged', version, known: true }
    if (failed[version] && !force) return { kind: failed[version].reason, version, known: true }
    tell({ kind: 'staging', version })
    const trouble = await prepare(version, distsOf(version))
    if (trouble) return trouble
    setCurrent(paths, version)
    return { kind: 'staged', version }
  }

  // Left over from a download that was cut short. Nothing else runs now.
  for (const name of readdirSync(paths.runtimes)) if (name.startsWith(PARTIAL)) rmSync(join(paths.runtimes, name), { recursive: true, force: true, maxRetries: 5 })
  const candidates = firstTries(usable)
  if (candidates.length === 0) {
    if (shell) return { kind: 'shell', version: shell }
    if (builds || offer.usable.length > 0) return none()
    throw new Error(`npm has no ${CORE} and ${KERNEL} that go together and can be used here`)
  }
  const open = force ? candidates : candidates.filter((version) => !failed[version])
  let trouble = { kind: failed[candidates[0]]?.reason, version: candidates[0] }
  for (const [index, version] of open.entries()) {
    const result = await prepare(version, distsOf(version))
    if (!result) {
      setCurrent(paths, version)
      return { kind: 'staged', version }
    }
    if (index === 0) trouble = result
  }
  return trouble
}

/** In the middle of a change the hash does not fit the file, or the file is not there. Then the build is asked for once more, a minute later. */
async function updateOnce() {
  const result = await update()
  if (!builds || result.kind !== 'package' || result.known) return result
  setFailed(paths, build, result.version, undefined)
  log('the test version is being replaced; trying again')
  await sleep(changesMs)
  return update()
}

const result = await updateOnce().catch((error) => {
  if (error instanceof Result) return error.status
  log(error.cause ? `${error.message}: ${error.cause.message ?? error.cause}` : error.stack)
  return { kind: fileTrouble(error) ?? 'error', folder: paths.root }
})
if (!stopping) {
  log(JSON.stringify(result))
  process.send(result, () => process.exit(0))
}
