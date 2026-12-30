/**
 * Downloaded kernels on disk, and which one to start. Each is there with its fishball-core, and the two are never changed apart.
 *
 *   runtimes/<core>_<kernel>/         a kernel and its core, by their versions. `runtime.json` is written last, once they have passed their checks
 *   runtimes/current.json             the kernel to start, whether it was opened since its download with all of the user's plugins
 *                                     (`ready`), and which one last had the user's data (`data`)
 *   runtimes/failed.json              kernels that did not pass their checks with this build of the app
 *   runtimes/again                    the user wants the kernel downloaded again at the next start
 *   downloads/                        the packages of the last kernel, so that the next one needs only what has changed
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { renameWithRetry } from './platform.mjs'
import { CORE, DSH, fits, goTogether, isAsNew, isNewer, newestFirst, partsOf } from './versions.mjs'

export const PARTIAL = '.partial-'
const MARKER = 'runtime.json'
/** The kernel's host script, see docs/KERNEL.md. */
export const HOST = 'kernel/host.mjs'
/** How builds before 1.5.0 named what they had downloaded: fishball-core and DSH, without the plugins. */
const OLD_NAME = /^\d[\w.+-]*__dsh-[\w.+-]+$/

export function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined }
}
/** Replaces the file in one step. */
export function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flush: true })
  renameWithRetry(`${file}.tmp`, file)
}

/** @typedef {{ id: string, dsh: string, folder: string, packages: string }} Kernel with its core. `id`: the name from `pairId` */

/** Marks a kernel folder as complete and checked. */
export const markVerified = (folder, id) => writeJson(join(folder, MARKER), { version: id })

/**
 * @param {string} id
 * @returns {Kernel | undefined} undefined when it is not there, incomplete, or not for this app
 */
export function findRuntime(paths, id, node = process.versions.node) {
  const versions = partsOf(id)
  if (!versions) return undefined
  const folder = join(paths.runtimes, id)
  const packages = join(folder, 'node_modules')
  const manifest = readJson(join(folder, 'package.json'))
  if (readJson(join(folder, MARKER))?.version !== id || manifest?.version !== versions.kernel || !fits(manifest, node)) return undefined
  // One from before 1.5.0 has its core inside.
  if (!manifest.bundleDependencies?.includes(CORE)) {
    const core = readJson(join(packages, CORE, 'package.json'))
    if (core?.version !== versions.core || !goTogether(core, manifest, node)) return undefined
  }
  const dsh = readJson(join(packages, DSH, 'package.json'))?.version
  if (!dsh || ![join(folder, HOST), join(packages, DSH, 'lib/bin.js')].every((file) => existsSync(file))) return undefined
  return { id, dsh, folder, packages }
}

/** @returns {{ current?: string, ready: boolean, data?: string }} */
function readCurrent(paths) {
  const state = readJson(paths.currentFile)
  const id = (value) => (partsOf(value) ? value : undefined)
  return { current: id(state?.current), ready: state?.ready === true, data: id(state?.data) }
}

/** The kernel that starts next time. */
export const setCurrent = (paths, id) => writeJson(paths.currentFile, { current: id, ready: false, data: readCurrent(paths).data })
export const nextRuntime = (paths) => readCurrent(paths).current
/** The kernel that last had the user's data. An older one may not be able to read it. */
export const dataRuntime = (paths) => readCurrent(paths).data

/** This kernel is about to start. Written only when it is news, so that a full disk keeps no kernel from its own data. */
export function useKernel(paths, { id }) {
  const { current, ready, data } = readCurrent(paths)
  if (current !== id || data !== id) writeJson(paths.currentFile, { current: id, ready: ready && current === id, data: id })
}
export const isReady = (paths) => readCurrent(paths).ready
export const markReady = (paths) => writeJson(paths.currentFile, { ...readCurrent(paths), ready: true })

/** Kernels that did not pass their checks with this build of the app. A newer app may well run them. */
export function readFailed(paths, build) {
  const failed = readJson(paths.failedFile)
  if (typeof failed !== 'object' || failed === null) return {}
  return Object.fromEntries(Object.entries(failed).filter(([, entry]) => entry?.build === build))
}
export function setFailed(paths, build, id, reason) {
  const { [id]: _old, ...failed } = readFailed(paths, build)
  writeJson(paths.failedFile, reason === undefined ? failed : { ...failed, [id]: { build, reason } })
}

/**
 * What to start: the last one that was downloaded. When that is not usable, or `current.json` was lost, the newest one on the disk that has
 * its mark and is not older than the user's data.
 * @returns {Kernel | undefined} undefined at the first start, and when there is none that works with this app
 */
export function chooseKernel(paths, build) {
  const { current, data } = readCurrent(paths)
  const failed = readFailed(paths, build)
  const usable = (id) => {
    const kernel = findRuntime(paths, id)
    return kernel && !failed[id] && (!data || isAsNew(id, data)) ? kernel : undefined
  }
  const next = usable(current)
  if (next || !existsSync(paths.runtimes)) return next
  return readdirSync(paths.runtimes).map((name) => usable(name)).filter(Boolean).sort((a, b) => newestFirst(a.id, b.id))[0]
}

/**
 * Removes what no start needs any more. Only after a successful one, and only folders that this feature made. A checked
 * kernel that is newer than the running one stays, so it is not downloaded again when `current.json` was lost.
 */
export async function cleanUp(paths, kernel, build) {
  const { current } = readCurrent(paths)
  const failed = readFailed(paths, build)
  const isWanted = (name) => {
    if ([current, kernel.id].includes(name)) return true
    const found = !failed[name] && findRuntime(paths, name)
    return Boolean(found && isNewer(found.id, kernel.id))
  }
  const names = existsSync(paths.runtimes) ? readdirSync(paths.runtimes) : []
  const old = names.filter((name) => (name.startsWith(PARTIAL) || partsOf(name) || OLD_NAME.test(name)) && !isWanted(name))
    .map((name) => join(paths.runtimes, name)).filter((path) => lstatSync(path).isDirectory())
  for (const path of old) await rm(path, { recursive: true, force: true, maxRetries: 3 })
}

/** Puts a finished folder in its place, instead of a damaged one of the same name. */
export function publish(paths, folder, id) {
  const target = join(paths.runtimes, id)
  if (existsSync(target)) renameWithRetry(target, join(paths.runtimes, `${PARTIAL}damaged-${Date.now()}`))
  renameWithRetry(folder, target)
}
