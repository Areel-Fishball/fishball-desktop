/**
 * Installs one kernel into a folder with npm's own installer library, which is bundled in the app. It runs in this process and
 * starts no other: no npm, no git, no compiler and no package's install script. The kernel package brings the full list of what
 * belongs to it, with the hash of each package, so nothing is chosen on the user's computer. fishball-core is not in that list, as it is
 * published by itself: npm says its hash, and all that it needs is inside it or is DSH's.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { renameWithRetry } from './platform.mjs'
import { readJson } from './runtimes.mjs'
import { CORE, differences, fits, goTogether, KERNEL, lockProblems, NeedsNewerApp, UnfitKernel } from './versions.mjs'

/** npm's own lockfiles have other names in a package, and its library does not follow those. */
const LOCK = 'kernel-lock.json'
const PROGRESS_MS = 500

/** The installer library, and with it what it uses itself. */
const library = () => createRequire(import.meta.url)('../lib/arborist.cjs')

const sizeOf = (path) => { try { return statSync(path).size } catch { return 0 } }
/** Where npm's cache keeps a package, by its hash. */
export function cachedFile(cache, integrity) {
  const hex = Buffer.from(/^sha512-(\S+)/.exec(integrity)[1], 'base64').toString('hex')
  return join(cache, 'content-v2/sha512', hex.slice(0, 2), hex.slice(2, 4), hex.slice(4))
}

/** Whether a package is for this system, as npm decides it. */
const isFor = (list, value) => !list || (list.includes(`!${value}`) ? false : list.every((item) => item.startsWith('!')) || list.includes(value) || list.includes('any'))
export const isWanted = ({ os, cpu, libc, inBundle }, { platform = process.platform, arch = process.arch } = {}) => !inBundle && isFor(os, platform) && isFor(cpu, arch)
  // Only what is for macOS and Windows is counted right: on Linux both kinds of libc are taken together.
  && (libc === undefined || platform === 'linux')

/** How much of a list has been downloaded. What is on its way counts too: npm's library writes it into `tmp` first. */
function downloaded(cache, files) {
  let bytes = 0
  for (const file of files) bytes += sizeOf(file)
  const tmp = join(cache, 'tmp')
  for (const name of existsSync(tmp) ? readdirSync(tmp) : []) { const file = join(tmp, name); if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) bytes += sizeOf(file) }
  return bytes
}

/** Downloads and unpacks one of our two packages, by the hash that npm has announced. */
async function fetchPackage({ name, version, dist, folder, registry, cache }) {
  if (!/^sha512-/.test(dist?.integrity ?? '')) throw new UnfitKernel(`${name} has no strong hash`)
  mkdirSync(cache, { recursive: true, mode: 0o700 })
  // A test version has an address of its own, where the file is another one after each build. So what was kept for that address counts for nothing.
  await library().pacote.extract(dist.url ?? `${registry}${name}/-/${name}-${version}.tgz`, folder, { registry, cache, integrity: dist.integrity, replaceRegistryHost: 'never', ...NETWORK, ...dist.url && { preferOffline: false, preferOnline: true } })
  const manifest = readJson(join(folder, 'package.json'))
  if (manifest?.name !== name || manifest.version !== version) throw new UnfitKernel(`the package is not the ${name} that npm announced`)
  return manifest
}

/**
 * Downloads and unpacks the kernel package itself, about 4 MB, and reads what belongs to it.
 * @param {object} options
 * @param {string} options.folder a new, empty folder
 * @param {{ integrity: string, url?: string }} options.dist what npm says about the package, or GitHub about a test version
 * @param {string} options.registry with a slash at the end
 * @param {string} options.cache stays when this is cut short, so that the next try goes on with what is there
 * @returns {Promise<{ lock: any, sizes?: { download: number, installed: number }, cached: number }>}
 */
export async function fetchKernel({ folder, version, dist, registry, cache, node = process.versions.node }) {
  const manifest = await fetchPackage({ name: KERNEL, version, dist, folder, registry, cache })
  if (!fits(manifest, node)) throw new NeedsNewerApp('the kernel is for another app')
  const lock = readJson(join(folder, LOCK))
  const problems = lockProblems(lock)
  if (problems.length > 0) throw new UnfitKernel(problems.slice(0, 5).join(', '))
  const files = filesOf(lock, cache)
  return { lock, sizes: manifest.fishballDesktop?.sizes?.[`${process.platform}-${process.arch}`], cached: downloaded(cache, files) }
}

/** Where the core waits until all else is installed: npm's library removes from `node_modules` what is not in its list. */
const CORE_ASIDE = '.core'
/** Downloads fishball-core into the folder of a kernel that `fetchKernel` has unpacked. The options are the same, for the core. */
export async function fetchCore({ folder, version, dist, registry, cache, node = process.versions.node }) {
  const manifest = await fetchPackage({ name: CORE, version, dist, folder: join(folder, CORE_ASIDE), registry, cache })
  if (!goTogether(manifest, readJson(join(folder, 'package.json')), node)) throw new UnfitKernel(`${CORE} ${version} does not go with this kernel`)
  const missing = Object.keys(manifest.dependencies ?? {}).filter((name) => !existsSync(join(folder, CORE_ASIDE, 'node_modules', name, 'package.json')))
  if (missing.length > 0) throw new UnfitKernel(`${CORE} ${version} does not bring ${missing.join(', ')}`)
}

const NETWORK = { fetchRetries: 2, timeout: 60_000, preferOffline: true }
const filesOf = (lock, cache) => [...new Set(Object.values(lock.packages).filter((entry) => entry.integrity && isWanted(entry)).map((entry) => cachedFile(cache, entry.integrity)))]

/** Installs all that belongs to a kernel that `fetchKernel` has unpacked, and its core. `onProgress` gets the bytes that are there so far. */
export async function installKernel({ folder, lock, registry, cache, onProgress = () => {}, log = () => {} }) {
  const { Arborist } = library()
  // Under the name that npm's library reads. It is written anew, so that the list is the one that was looked at.
  writeFileSync(join(folder, 'package-lock.json'), JSON.stringify(lock))
  // The library reads no npm configuration by itself, so what is not set here has npm's default.
  const arborist = new Arborist({
    path: folder, registry, replaceRegistryHost: 'always', cache, ignoreScripts: true, binLinks: false, audit: false, fund: false, git: false,
    allowGit: 'none', allowRemote: 'none', allowFile: 'none', allowDirectory: 'none', ...NETWORK,
  })
  log(`installing ${Object.keys(lock.packages).length} packages`)
  const files = filesOf(lock, cache)
  const tell = () => onProgress(downloaded(cache, files))
  tell()
  const timer = setInterval(tell, PROGRESS_MS)
  try { await arborist.reify({ save: false }) } finally { clearInterval(timer) }

  const other = differences(lock, JSON.parse(readFileSync(join(folder, 'node_modules/.package-lock.json'), 'utf8')))
  if (other.length > 0) throw new UnfitKernel(other.slice(0, 5).join(', '))
  const core = join(folder, CORE_ASIDE)
  if (existsSync(core)) renameWithRetry(core, join(folder, 'node_modules', CORE))
  // DSH's install script would do this, and none was run.
  for (const path of Object.keys(lock.packages).filter((name) => name.endsWith('node_modules/node-pty'))) {
    const helper = join(folder, path, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper')
    if (existsSync(helper)) chmodSync(helper, 0o755)
  }
}

/** Leaves in the cache only what this kernel needs, so that it does not grow with each update. `dists`: of the kernel and its core. */
export async function tidyCache(cache, lock, dists) {
  const wanted = new Set([...dists.map(({ integrity }) => integrity), ...Object.values(lock.packages).map((entry) => entry.integrity)])
  await library().cacache.verify(cache, { filter: (entry) => wanted.has(entry.integrity) })
}
