/**
 * The test release of this repository: a kernel from `staging` and the app for Linux and Windows. The kernel is built with the connector from the connector's test release, tried with the
 * fishball-core from Fishball's. Neither is on npm, so scripts/with-packages.mjs stands in for it. In this order, see .github/workflows/staging.yml:
 *
 *   node scripts/pack-staging.mjs fetch <folder> [address]               downloads both and points this checkout at them. Needs no node_modules
 *   node scripts/with-packages.mjs <folder> npm install
 *   node scripts/with-packages.mjs <folder> node scripts/pack-staging.mjs sync
 *   node scripts/with-packages.mjs <folder> npm ci
 *   npm run package:kernel                                                makes the kernel, installs it as the app does, and checks it
 *   node scripts/pack-staging.mjs app                                     gives the app the name of a test build; then make its installers
 *   node scripts/pack-staging.mjs pack <folder> <out folder>             gives the kernel such a name, and puts all files there
 *
 * It changes the manifests and the lockfile of the checkout that it runs in, so never commit after it.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { integrityOf } from './lib/packages.mjs'
import { commitOf, RELEASE, repack, stagingVersion, writeRelease } from './staging-release.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const GITHUB = 'https://github.com/Areel-Fishball'
const CORE = 'fishball-core'
const CONNECTOR = 'dsh-agent-connector'
const KERNEL = 'fishball-desktop-kernel'
const SELF = 'fishball-desktop'
/** Which repository has which package in its test release. */
const SOURCES = { 'dsh-fishball': CORE, 'dsh-agent-connector': CONNECTOR }
/** The ends of the installers' names: as they are made, and in the release, where they never change. The Mac app is not among them, see docs/RELEASING.md. */
const INSTALLERS = { 'fishball-desktop-linux': ['amd64.deb', 'amd64.deb'], 'fishball-desktop-windows': ['test-setup.exe', 'setup.exe'] }
const APP = 'apps/desktop/package.json'
const COMMITS = 'commits.json'
const LOCK = 'package-lock.json'

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n')

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`${response.status} for ${url}. Has that repository's staging been pushed?`)
  return Buffer.from(await response.arrayBuffer())
}

/** One package of another repository's test release, with its hash checked. */
export async function fetchTest(address, repository, name) {
  const at = (file) => `${address}/${repository}/releases/download/${RELEASE.tag}/${file}`
  const list = JSON.parse(await download(at(RELEASE.list)))
  if (list.format !== RELEASE.format) throw new Error(`${repository} has a test release of another format: ${list.format}`)
  const { file, integrity } = list.files[name]
  const data = await download(at(file))
  if (integrityOf(data) !== integrity) throw new Error(`${file} is not the one in ${RELEASE.list}. If it is just being replaced, run this again`)
  return { data, version: list.version, commit: list.commits[repository] }
}

/** The checkout takes `version` of both, whatever it was pinned to, and npm asks anew for what belongs to them. */
export function pinPackages(manifest, lock, version) {
  const names = Object.values(SOURCES)
  for (const name of names) manifest.dependencies[name] = lock.packages[''].dependencies[name] = version
  for (const path of Object.keys(lock.packages)) if (names.some((name) => path === `node_modules/${name}` || path.startsWith(`node_modules/${name}/`))) delete lock.packages[path]
}

/**
 * The test build's own manifest. It goes with every test core of its number and with the releases after that, which semver
 * only says of a prerelease when the range begins with one.
 */
export function testManifest(manifest, version, core) {
  const engines = { ...manifest.engines, [CORE]: `>=${core}-${RELEASE.label}.0 <${Number(core.split('.')[0]) + 1}.0.0-0` }
  return { ...manifest, version, engines }
}

async function fetchBoth(folder, address = GITHUB) {
  mkdirSync(folder, { recursive: true })
  const found = Object.fromEntries(await Promise.all(Object.entries(SOURCES).map(async ([repository, name]) => [repository, await fetchTest(address, repository, name)])))
  // Under the plain number of the core: the checks here want one number for both, as on npm.
  const core = found['dsh-fishball'].version.split('-')[0]
  const scratch = mkdtempSync(join(tmpdir(), 'fishball-test-'))
  try {
    for (const [repository, name] of Object.entries(SOURCES)) {
      const file = join(scratch, `${name}.tgz`)
      writeFileSync(file, found[repository].data)
      repack(file, join(folder, `${name}.tgz`), scratch, (manifest) => ({ ...manifest, version: core }))
    }
  } finally { rmSync(scratch, { recursive: true, force: true }) }
  writeJson(join(folder, COMMITS), Object.fromEntries(Object.entries(found).map(([repository, { commit, version }]) => [repository, { hash: commit, version }])))
  const [manifest, lock] = [readJson(join(ROOT, 'package.json')), readJson(join(ROOT, LOCK))]
  pinPackages(manifest, lock, core)
  writeJson(join(ROOT, 'package.json'), manifest)
  writeJson(join(ROOT, LOCK), lock)
  for (const { version } of Object.values(found)) console.log(version)
}

async function sync() {
  const { syncUpstream } = await import('./sync-upstream.mjs')
  // Electron itself is not needed for a kernel, and its Node is looked at when the versions are really raised.
  const { node } = readJson(join(ROOT, 'versions.json'))
  const { versions, changes } = await syncUpstream({ readElectronNode: () => node })
  console.log(`${CORE} ${versions.core}, DSH ${versions.dsh}, ${changes.length} changes`)
}

/** Whoever has the app sees from its name that it is a test build, and the release of that number can take its place. */
function nameApp() {
  const manifest = readJson(join(ROOT, APP))
  manifest.version = stagingVersion(manifest.version, [commitOf(ROOT)])
  writeJson(join(ROOT, APP), manifest)
  console.log(manifest.version)
}

/** Copies the installers of this app version. @returns {Record<string, string>} their new names */
export function takeInstallers(from, out, version) {
  return Object.fromEntries(Object.entries(INSTALLERS).map(([name, [made, end]]) => {
    const file = `${SELF}-${RELEASE.label}-${end}`
    copyFileSync(join(from, `Fishball-Desktop-${version}-${made}`), join(out, file))
    return [name, file]
  }))
}

async function pack(folder, out) {
  const { kernelFile, packKernel } = await import('./lib/kernel.mjs')
  const { listApps } = await import('./list-app.mjs')
  const pinned = readJson(join(ROOT, 'versions.json'))
  const { 'dsh-fishball': core, 'dsh-agent-connector': connector } = readJson(join(folder, COMMITS))
  const self = commitOf(ROOT)
  // The connector is inside the kernel, so a new one makes another kernel of the same commit here.
  const commits = { [SELF]: self, [CONNECTOR]: { ...connector, time: timeIn(connector.version) }, 'dsh-fishball': { ...core, time: timeIn(core.version) } }
  const version = stagingVersion(pinned.kernel, [commits[SELF], commits[CONNECTOR]])
  const scratch = mkdtempSync(join(tmpdir(), 'fishball-test-'))
  try {
    execFileSync('tar', ['-xzf', kernelFile(pinned.kernel), '-C', scratch])
    const kernel = join(scratch, 'package')
    const manifest = testManifest(readJson(join(kernel, 'package.json')), version, pinned[CORE])
    writeJson(join(kernel, 'package.json'), manifest)
    const lock = readJson(join(kernel, 'kernel-lock.json'))
    Object.assign(lock, { version })
    Object.assign(lock.packages[''], { version, engines: manifest.engines })
    writeFileSync(join(kernel, 'kernel-lock.json'), JSON.stringify(lock))
    const file = `${KERNEL}-staging.tgz`
    packKernel(kernel, join(out, file))
    const installers = takeInstallers(join(ROOT, 'dist'), out, readJson(join(ROOT, APP)).version)
    // How an app finds its newer version. Each is a file like the others.
    const lists = Object.fromEntries(listApps(out).map((name) => [name, name]))
    writeRelease(out, { version, commits, files: { [KERNEL]: file, ...installers, ...lists } })
    console.log(`${version}\n${join(out, file)}`)
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}

/** `2027-01-02T09:30:00Z`, out of a test build's version. */
const timeIn = (version) => version.split('.')[3].replace(/(....)(..)(..)(..)(..)(..)/, '$1-$2-$3T$4:$5:$6Z')

if (import.meta.main) {
  const [mode, folder, other] = process.argv.slice(2)
  if (mode === 'fetch' && folder) await fetchBoth(resolve(folder), other)
  else if (mode === 'sync') await sync()
  else if (mode === 'app') nameApp()
  else if (mode === 'pack' && folder && other && existsSync(join(folder, COMMITS))) await pack(resolve(folder), resolve(other))
  else { console.error('usage: see the head of scripts/pack-staging.mjs'); process.exitCode = 2 }
}
