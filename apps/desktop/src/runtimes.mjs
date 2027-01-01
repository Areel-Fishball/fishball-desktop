/**
 * Downloaded kernels on disk, and which one to start. Each is there with its fishball-core, and the two are never changed apart.
 *
 *   runtimes/<core>_<kernel>/         a kernel and its core, by their versions. `runtime.json` is written last, once they have passed their checks
 *   runtimes/test-<hash>/             the same for a test version, whose name is too long for a path on Windows
 *   runtimes/current.json             the kernel to start, whether it was opened since its download with all of the user's plugins
 *                                     (`ready`), and which one last had the user's data (`data`)
 *   runtimes/failed.json              kernels that did not pass their checks with this build of the app
 *   runtimes/again                    the user wants the kernel downloaded again at the next start
 *   downloads/                        the packages of the last kernel, so that the next one needs only what has changed
 */
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { renameWithRetry } from './platform.mjs'
import { readCurrent, readJson, writeJson } from './state.mjs'
import { dataFor, wantsTest } from './test-version.mjs'
import { CORE, DSH, fits, goTogether, isNewer, isTest, newestFirst, partsOf } from './versions.mjs'

export * from './state.mjs'

export const PARTIAL = '.partial-'
const MARKER = 'runtime.json'
/** The kernel's host script, see docs/KERNEL.md. */
export const HOST = 'kernel/host.mjs'
/** How builds before 1.5.0 named what they had downloaded: fishball-core and DSH, without the plugins. */
const OLD_NAME = /^\d[\w.+-]*__dsh-[\w.+-]+$/

/** @typedef {{ id: string, dsh: string, folder: string, packages: string }} Kernel with its core. `id`: the name from `pairId` */

/** As short as a release's name: a path can be 247 characters long below such a folder on Windows, where some programs stop at 260. */
const TEST_FOLDER = /^test-[\da-f]{6}$/
export const folderOf = (paths, id) => join(paths.runtimes, isTest(id) ? `test-${createHash('sha256').update(id).digest('hex').slice(0, 6)}` : id)
/** The kernel in a folder of `runtimes`, by its name, or undefined when it is something else. */
const idIn = (paths, name) => (TEST_FOLDER.test(name) ? readJson(join(paths.runtimes, name, MARKER))?.version : partsOf(name) && name)

/** Marks a kernel folder as complete and checked. */
export const markVerified = (folder, id) => writeJson(join(folder, MARKER), { version: id })

/**
 * @param {string} id
 * @returns {Kernel | undefined} undefined when it is not there, incomplete, or not for this app
 */
export function findRuntime(paths, id, node = process.versions.node) {
  const versions = partsOf(id)
  if (!versions) return undefined
  const folder = folderOf(paths, id)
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
 * its mark, is of the kind that the user wants, and can read the user's data. A release after a test version can also have a copy of older data.
 * @returns {Kernel | undefined} undefined at the first start, and when there is none that works with this app
 */
export function chooseKernel(paths, build) {
  const { current } = readCurrent(paths)
  const failed = readFailed(paths, build)
  const usable = (id) => {
    const kernel = findRuntime(paths, id)
    return kernel && !failed[id] && dataFor(paths, id) ? kernel : undefined
  }
  const next = usable(current)
  if (next || !existsSync(paths.runtimes)) return next
  return readdirSync(paths.runtimes).map((name) => usable(idIn(paths, name))).filter((kernel) => kernel && isTest(kernel.id) === wantsTest(paths)).sort((a, b) => newestFirst(a.id, b.id))[0]
}

/**
 * Removes what no start needs any more. Only after a successful one, and only folders that this feature made. A checked
 * kernel of the same kind that is newer than the running one stays, so it is not downloaded again when `current.json` was lost.
 */
export async function cleanUp(paths, kernel, build) {
  const { current } = readCurrent(paths)
  const failed = readFailed(paths, build)
  const isWanted = (name) => {
    const id = idIn(paths, name)
    if (id && [current, kernel.id].includes(id)) return true
    const found = !failed[id] && findRuntime(paths, id)
    return Boolean(found && isTest(id) === isTest(kernel.id) && isNewer(id, kernel.id))
  }
  const names = existsSync(paths.runtimes) ? readdirSync(paths.runtimes) : []
  const old = names.filter((name) => (name.startsWith(PARTIAL) || TEST_FOLDER.test(name) || partsOf(name) || OLD_NAME.test(name)) && !isWanted(name))
    .map((name) => join(paths.runtimes, name)).filter((path) => lstatSync(path).isDirectory())
  for (const path of old) await rm(path, { recursive: true, force: true, maxRetries: 3 })
}

/** Puts a finished folder in its place, instead of a damaged one of the same name. */
export function publish(paths, folder, id) {
  const target = folderOf(paths, id)
  if (existsSync(target)) renameWithRetry(target, join(paths.runtimes, `${PARTIAL}damaged-${Date.now()}`))
  renameWithRetry(folder, target)
}
