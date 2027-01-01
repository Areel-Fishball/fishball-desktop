/**
 * An npm registry on this computer that offers kernels of ours and the fishball-core for them, which are not on npm, and hands on everything else from npm. What came
 * from npm is kept in `dist/kernel/npm`, so only the first run needs a network.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import semver from 'semver'
import { fetchCore, fetchKernel, installKernel } from '../../apps/desktop/src/installer.mjs'
import { findRuntime, folderOf, markVerified, setCurrent } from '../../apps/desktop/src/runtimes.mjs'
import { CORE, KERNEL, NPM, pairId } from '../../apps/desktop/src/versions.mjs'
import { ROOT } from './dsh.mjs'
import { integrityOf, manifestIn } from './packages.mjs'
import { bundledEntries, KERNELS, kernelFile, packKernel } from './kernel.mjs'

/** @typedef {Record<string, { manifest: any, data: Buffer, dist?: any }>} Packages by version. `dist` replaces what is said about the file */
/**
 * @param {{ kernels: Packages, cores: Packages }} offer
 * @param {object} [options]
 * @param {string} [options.latest] of the kernels
 * @param {string} [options.latestCore]
 * @param {Record<string, Buffer>} [options.packages] other files by path, instead of those from npm
 */
export async function kernelRegistry({ kernels, cores }, { latest = Object.keys(kernels).at(-1), latestCore = Object.keys(cores).at(-1), packages } = {}) {
  const registry = {
    latest, kernels, latestCore, cores,
    /** Paths of the files that were sent. */
    files: [],
    /** How often someone asked for the versions of the kernel. */
    asked: 0,
    /** `metadata` never answers a question about versions; `files` sends no file; `half` sends half of each file and hangs up. */
    hang: undefined,
    /** Bytes a second for each file, or as fast as it goes. */
    speed: undefined,
  }
  const kept = join(KERNELS, 'npm')
  async function fromNpm(path) {
    if (packages) { if (!packages[path]) throw new Error('not there'); return packages[path] }
    const file = join(kept, encodeURIComponent(path))
    if (existsSync(file)) return readFileSync(file)
    for (let tries = 1; ; tries++) {
      try {
        const response = await fetch(NPM + path)
        if (!response.ok) throw new Error(`npm answered ${response.status} for ${path}`)
        const data = Buffer.from(await response.arrayBuffer())
        mkdirSync(kept, { recursive: true })
        const part = `${file}.${process.pid}`
        writeFileSync(part, data)
        renameSync(part, file)
        return data
      } catch (error) { if (tries === 4) throw error }
    }
  }
  const server = createServer(async (request, response) => {
    response.on('error', () => {})
    const path = decodeURIComponent(request.url.slice(1))
    try {
      if (path === KERNEL || path === CORE) {
        if (path === KERNEL) registry.asked++
        if (registry.hang === 'metadata') return
        const versions = Object.fromEntries(Object.entries(path === KERNEL ? registry.kernels : registry.cores).map(([version, { manifest, data, dist }]) => (
          [version, { ...manifest, dist: { tarball: `${registry.url}/none`, integrity: integrityOf(data), ...dist } }])))
        response.writeHead(200, { 'content-type': 'application/json' })
        return response.end(JSON.stringify({ name: path, 'dist-tags': { latest: path === KERNEL ? registry.latest : registry.latestCore }, versions }))
      }
      registry.files.push(path)
      if (registry.hang === 'files') return
      const own = [KERNEL, CORE].find((name) => path.startsWith(`${name}/-/${name}-`))
      const found = own && (own === KERNEL ? registry.kernels : registry.cores)[path.slice(`${own}/-/${own}-`.length, -'.tgz'.length)]
      if (!path.endsWith('.tgz') || (own && !found)) { response.writeHead(404); return response.end('{}') }
      const data = own ? found.data : await fromNpm(path)
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': data.length })
      if (registry.hang === 'half' && !own) { response.write(data.subarray(0, data.length / 2)); setTimeout(() => response.destroy(), 200); return }
      if (!registry.speed) return response.end(data)
      const step = Math.ceil(registry.speed / 10)
      for (let at = 0; at < data.length && !response.destroyed; at += step) { response.write(data.subarray(at, at + step)); await new Promise((done) => setTimeout(done, 100)) }
      response.end()
    } catch (error) { console.error(`registry: ${path}: ${error.message}`); response.destroy() }
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  registry.url = `http://127.0.0.1:${server.address().port}`
  registry.close = () => { server.closeAllConnections(); server.close() }
  return registry
}

/** A kernel package that `npm run package:kernel` has made. */
export function packedKernel(version) {
  const file = kernelFile(version)
  if (!existsSync(file)) throw new Error('There is no kernel package. Run `npm run package:kernel` first.')
  return { manifest: manifestIn(file), data: readFileSync(file) }
}

const inRoot = (file) => JSON.parse(readFileSync(join(ROOT, file), 'utf8'))
let core
/** The fishball-core of this checkout as a package. It is on npm, or `with-packages.mjs` has brought it; here is only what it unpacks to. */
export function packedCore() { return core ??= changedCore(pinnedCore()) }

/**
 * @param {string} version
 * @param {(folder: string) => void} [edit] changes the unpacked package
 */
export function changedCore(version, edit = () => {}) {
  const temp = mkdtempSync(join(tmpdir(), 'fishball-core-'))
  try {
    const folder = join(temp, 'package')
    cpSync(join(ROOT, 'node_modules', CORE), folder, { recursive: true })
    edit(folder)
    return packCore(folder, version)
  } finally { rmSync(temp, { recursive: true, force: true }) }
}
/** Packs an unpacked core under a version. The folder is called `package`. */
function packCore(folder, version) {
  const file = join(folder, 'package.json')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), version }))
  return { manifest: JSON.parse(readFileSync(file, 'utf8')), data: execFileSync('tar', ['-czf', '-', '-C', join(folder, '..'), 'package'], { maxBuffer: 1e9 }) }
}

/** What a registry offers of this checkout. */
export const packedPair = (version = pinnedKernel()) => ({ kernels: { [version]: packedKernel(version) }, cores: { [pinnedCore()]: packedCore() } })
/** Puts what a registry offers into a folder, for a trial that runs without this checkout. */
export function writePackages(folder, offer) {
  for (const [kind, all] of Object.entries(offer)) {
    mkdirSync(join(folder, kind), { recursive: true })
    for (const [version, { manifest, data }] of Object.entries(all)) {
      writeFileSync(join(folder, kind, `${version}.json`), JSON.stringify(manifest))
      writeFileSync(join(folder, kind, `${version}.tgz`), data)
    }
  }
}
/** @returns {{ kernels: Packages, cores: Packages }} each older first */
export function readPackages(folder) {
  const all = (kind) => Object.fromEntries(readdirSync(join(folder, kind)).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -'.json'.length)).sort(semver.compare)
    .map((version) => [version, { manifest: JSON.parse(readFileSync(join(folder, kind, `${version}.json`), 'utf8')), data: readFileSync(join(folder, kind, `${version}.tgz`)) }]))
  return { kernels: all('kernels'), cores: all('cores') }
}
/** The name in `runtimes` of the kernel of this checkout with its core. */
export const pinnedId = () => pairId(pinnedCore(), pinnedKernel())

/**
 * The folder of a kernel that was installed by the app's own code, for tests that need Fishball but not its download. It is made
 * once for each package file, with the core of this checkout. Never change it: every test links to it.
 */
export async function installedKernel(version, { fresh = false, log = () => {} } = {}) {
  const kernel = packedKernel(version)
  const dist = { integrity: integrityOf(kernel.data) }
  const root = join(KERNELS, 'installed')
  const id = pairId(pinnedCore(), version)
  const folder = folderOf({ runtimes: root }, id)
  const mark = join(root, `${id}.integrity`)
  const made = `${dist.integrity} ${inRoot('package-lock.json').packages[`node_modules/${CORE}`].integrity}`
  if (!fresh && findRuntime({ runtimes: root }, id) && existsSync(mark) && readFileSync(mark, 'utf8') === made) return folder
  const offer = packedPair(version)
  const registry = await kernelRegistry(offer)
  const partial = join(root, `.partial-${process.pid}`)
  try {
    rmSync(partial, { recursive: true, force: true })
    mkdirSync(partial, { recursive: true })
    const options = { folder: partial, registry: `${registry.url}/`, cache: join(root, '.cache') }
    const { lock, sizes } = await fetchKernel({ ...options, version, dist })
    await fetchCore({ ...options, version: pinnedCore(), dist: { integrity: integrityOf(offer.cores[pinnedCore()].data) } })
    let last = 0
    await installKernel({ ...options, lock, log, onProgress: (bytes) => { last = bytes } })
    log(`downloaded ${Math.round(last / 1e6)} MB, ${Math.round((sizes?.download ?? 0) / 1e6)} MB were announced`)
    markVerified(partial, id)
    rmSync(folder, { recursive: true, force: true })
    renameSync(partial, folder)
    writeFileSync(mark, made)
    return folder
  } finally { registry.close(); rmSync(partial, { recursive: true, force: true }) }
}

/**
 * Another version of a kernel package that `npm run package:kernel` has made, for tests of updates.
 * @param {string} from its version
 * @param {string} version the new one
 * @param {(folder: string) => void} [edit] changes the unpacked package
 */
export function changedKernel(from, version, edit = () => {}) {
  const temp = mkdtempSync(join(tmpdir(), 'fishball-kernel-'))
  try {
    execFileSync('tar', ['-xzf', kernelFile(from), '-C', temp])
    const folder = join(temp, 'package')
    const change = (name, set) => { const file = join(folder, name); const value = JSON.parse(readFileSync(file, 'utf8')); set(value); writeFileSync(file, JSON.stringify(value)) }
    edit(folder)
    const own = (dependencies, names) => { for (const name of names) dependencies[name] = JSON.parse(readFileSync(join(folder, 'node_modules', name, 'package.json'), 'utf8')).version }
    change('package.json', (manifest) => { manifest.version = version; own(manifest.dependencies, manifest.bundleDependencies) })
    change('kernel-lock.json', (lock) => {
      lock.version = lock.packages[''].version = version
      own(lock.packages[''].dependencies, lock.packages[''].bundleDependencies)
      for (const name of lock.packages[''].bundleDependencies) {
        for (const path of Object.keys(lock.packages)) if (path === `node_modules/${name}` || path.startsWith(`node_modules/${name}/`)) delete lock.packages[path]
        Object.assign(lock.packages, bundledEntries(folder, `node_modules/${name}`))
      }
    })
    const file = join(temp, 'kernel.tgz')
    packKernel(folder, file)
    return { manifest: manifestIn(file), data: readFileSync(file) }
  } finally { rmSync(temp, { recursive: true, force: true }) }
}

/** The kernel of this checkout as another version of itself, to update to. */
export const nextKernel = (version) => changedKernel(pinnedKernel(), version)

/**
 * What a trial of the app needs of kernels and cores, older first: those of this checkout and an earlier kernel, or else the kernel once more with a
 * higher number.
 * @param {string} [earlier] the package of a kernel from before 1.5.0, which has its core inside. Here the two are taken apart
 * @returns {{ kernels: Packages, cores: Packages }}
 */
export function trialKernels(earlier) {
  const version = pinnedKernel()
  const own = packedPair()
  if (!earlier) { const next = semver.inc(version, 'minor'); own.kernels[next] = nextKernel(next); return own }
  const old = splitKernel(earlier)
  const [before] = Object.keys(old.kernels)
  if (!semver.lt(before, version)) throw new Error(`${earlier} is not older than ${version}`)
  return { kernels: { ...old.kernels, ...own.kernels }, cores: { ...old.cores, ...own.cores } }
}

/** A kernel from before 1.5.0 as the two packages that it would be now. */
function splitKernel(file) {
  const temp = mkdtempSync(join(tmpdir(), 'fishball-kernel-'))
  try {
    execFileSync('tar', ['-xzf', resolve(file), '-C', temp])
    const folder = join(temp, 'package')
    const inside = join(folder, 'node_modules', CORE)
    mkdirSync(join(temp, 'core'))
    renameSync(inside, join(temp, 'core/package'))
    const { version } = JSON.parse(readFileSync(join(temp, 'core/package/package.json'), 'utf8'))
    const without = (manifest) => { delete manifest.dependencies[CORE]; manifest.bundleDependencies = manifest.bundleDependencies.filter((name) => name !== CORE); manifest.engines[CORE] = `^${version}` }
    const change = (name, set) => { const path = join(folder, name); const value = JSON.parse(readFileSync(path, 'utf8')); set(value); writeFileSync(path, JSON.stringify(value)) }
    change('package.json', without)
    change('kernel-lock.json', ({ packages }) => {
      without(packages[''])
      for (const path of Object.keys(packages)) if (path === `node_modules/${CORE}` || path.startsWith(`node_modules/${CORE}/`)) delete packages[path]
    })
    const packed = join(temp, 'kernel.tgz')
    packKernel(folder, packed)
    const manifest = manifestIn(packed)
    return { kernels: { [manifest.version]: { manifest, data: readFileSync(packed) } }, cores: { [version]: packCore(join(temp, 'core/package'), version) } }
  } finally { rmSync(temp, { recursive: true, force: true }) }
}

/** Gives a home a kernel from before 1.5.0 as the app of that time has left it: with the core inside, under the kernel's version alone. */
export async function giveEarlierKernel(paths, file) {
  const { version } = manifestIn(file)
  const data = readFileSync(file)
  const registry = await kernelRegistry({ kernels: { [version]: { manifest: {}, data } }, cores: {} })
  const folder = join(paths.runtimes, version)
  try {
    mkdirSync(folder, { recursive: true })
    const options = { folder, registry: `${registry.url}/`, cache: paths.downloads }
    const { lock } = await fetchKernel({ ...options, version, dist: { integrity: integrityOf(data) } })
    await installKernel({ ...options, lock })
    markVerified(folder, version)
    setCurrent(paths, version)
    return version
  } finally { registry.close() }
}

/** Gives a home the kernel of this checkout, as if the app had downloaded it. */
export async function giveKernel(paths, version = pinnedKernel()) {
  const folder = await installedKernel(version)
  mkdirSync(paths.runtimes, { recursive: true })
  const id = pairId(pinnedCore(), version)
  symlinkSync(folder, folderOf(paths, id))
  setCurrent(paths, id)
}
export const pinnedKernel = () => inRoot('versions.json').kernel
export const pinnedCore = () => inRoot('versions.json')[CORE]
