/** Which kernel packages this app can use, and which fishball-core goes with which of them. No I/O. What the number stands for is in docs/KERNEL.md. */
import semver from 'semver'

export const KERNEL = 'fishball-desktop-kernel'
export const CORE = 'fishball-core'
export const DSH = '@deepseek-ai/dsh'
/** What this app offers a kernel and wants from it. A kernel names the number that it needs in `engines`. */
export const INTERFACE = 1
const NEEDS = 'fishball-desktop'
/** Where the addresses in a kernel's own list lead. */
export const NPM = 'https://registry.npmjs.org/'

/** Another place to download from is for tests only, so it must be on this computer. */
export function onThisComputer(override) {
  const url = URL.parse(override ?? '')
  return url?.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname) ? `${url.origin}/` : undefined
}

/** A kernel that this app cannot use, as opposed to a download that was interrupted. Not tried again by itself. */
export class UnfitKernel extends Error {}
/** One that needs a newer app. */
export class NeedsNewerApp extends UnfitKernel {}

/** Exactly as semver writes it, so it is safe in a path. */
export const isExact = (version) => typeof version === 'string' && version.length <= 64 && semver.valid(version) === version

/** A build of a repository's branch `staging`, from GitHub and never from npm: `1.6.0-staging.<time>.<commits>`. See test-builds.mjs. */
const TEST_BUILD = /^(\d+\.\d+\.\d+)-staging\.\d+\.g?([\da-f]+)/
export const isTestVersion = (version) => TEST_BUILD.test(version)
/** A test build counts as the release that it is to become: for a range, semver puts it below that one. */
export const asReleased = (version) => TEST_BUILD.exec(version)?.[1] ?? version

/** The interface that a kernel needs, or undefined. */
const interfaceOf = (manifest) => { const number = Number(manifest?.engines?.[NEEDS]); return Number.isInteger(number) && number > 0 ? number : undefined }

/** Whether this app can run a kernel, by its manifest. */
export const fits = (manifest, node) => interfaceOf(manifest) === INTERFACE
  && Boolean(semver.validRange(manifest.engines.node)) && semver.satisfies(node, manifest.engines.node)

/**
 * Whether a fishball-core goes with a kernel, by their manifests. The kernel says which ones it knows, the core which DSH it runs on, and
 * a core that asks for more than an earlier kernel has can name the kernel that it needs.
 */
export function goTogether(core, kernel, node) {
  const wants = core?.engines ?? {}
  const covers = (range, version, options) => typeof range === 'string' && Boolean(semver.validRange(range)) && isExact(version) && semver.satisfies(asReleased(version), range, options)
  return covers(kernel?.engines?.[CORE], core?.version)
    // As DSH itself decides it.
    && covers(wants.dsh, kernel.dependencies?.[DSH], { includePrerelease: true })
    && (wants.node === undefined || covers(wants.node, node)) && (wants[KERNEL] === undefined || covers(wants[KERNEL], kernel.version))
}

/** What runs is a fishball-core and a kernel in one folder, which has this name. */
export const pairId = (core, kernel) => `${core}_${kernel}`
/**
 * @returns {{ core: string, kernel: string } | undefined} undefined when it is not such a name. One version alone is a kernel from before
 *   1.5.0, which has a fishball-core of the same version inside.
 */
export function partsOf(id) {
  if (typeof id !== 'string') return undefined
  const [core, kernel = core, ...more] = id.split('_')
  return more.length === 0 && isExact(core) && isExact(kernel) ? { core, kernel } : undefined
}
/** Whether it is a test version. The core and the kernel of one pair always come from the same place. */
export const isTest = (id) => { const parts = partsOf(id); return parts !== undefined && isTestVersion(parts.core) && isTestVersion(parts.kernel) }
/** The same for the app, which has one version and one commit. */
export function nameOfApp(version, isChinese = false) {
  const [, number, commit] = TEST_BUILD.exec(version) ?? []
  return !number ? version : isChinese ? `${number} 测试版 ${commit}` : `${number} test version ${commit}`
}
/** What people read. A test version is named by the commits that it was built from. */
export function nameOf(id, isChinese = false) {
  const { core, kernel } = partsOf(id)
  if (isTest(id)) {
    const [[, version, commit], [, , kernelCommit]] = [TEST_BUILD.exec(core), TEST_BUILD.exec(kernel)]
    return isChinese ? `${version} 测试版 ${commit}（内核 ${kernelCommit}）` : `${version} test version ${commit} (kernel ${kernelCommit})`
  }
  return core === kernel ? core : isChinese ? `${core}（内核 ${kernel}）` : `${core} (kernel ${kernel})`
}
/** Neither its core nor its kernel is older, so it can read what the other has written. */
export function isAsNew(id, than) {
  const [a, b] = [partsOf(id), partsOf(than)]
  return semver.gte(a.core, b.core) && semver.gte(a.kernel, b.kernel)
}
/** The same by their release numbers alone: a test version is as new as the release that it is to become. */
export function hasSameOrHigherNumbers(id, than) {
  const [a, b] = [partsOf(id), partsOf(than)].map(({ core, kernel }) => pairId(asReleased(core), asReleased(kernel)))
  return isAsNew(a, b)
}
export const isNewer = (id, than) => isAsNew(id, than) && !isAsNew(than, id)
/** The newest kernel first, and with it the newest core. */
export function newestFirst(a, b) {
  const [first, second] = [partsOf(a), partsOf(b)]
  return semver.rcompare(first.kernel, second.kernel) || semver.rcompare(first.core, second.core)
}

/** `latest` is the newest that is meant for users: what is above it is still being tried. Prereleases and deprecated ones do not count. */
function releasedOn(document, name) {
  const latest = document?.['dist-tags']?.latest
  if (!isExact(latest) || !document.versions?.[latest]) throw new Error(`npm has no latest version of ${name}`)
  const versions = Object.keys(document.versions).filter((version) => isExact(version) && !semver.prerelease(version)
    && !document.versions[version].deprecated && semver.lte(version, latest))
  return { latest, manifests: versions.map((version) => ({ ...document.versions[version], version })) }
}

/**
 * What this app can use of what is on npm, newest first.
 * @param {any} kernels npm's document for the kernel package
 * @param {any} cores the same for fishball-core
 * @returns {{ usable: string[], shell?: string }} `usable`: names as from `pairId`. `shell`: the latest kernel, when it needs a newer app
 */
export function selectPairs(kernels, cores, node) {
  const { latest, manifests } = releasedOn(kernels, KERNEL)
  const released = releasedOn(cores, CORE).manifests
  const fitting = manifests.filter((kernel) => fits(kernel, node))
  return {
    usable: fitting.flatMap((kernel) => released.filter((core) => goTogether(core, kernel, node)).map((core) => pairId(core.version, kernel.version))).sort(newestFirst),
    shell: manifests.some(({ version }) => version === latest) && !fitting.some(({ version }) => version === latest) ? latest : undefined,
  }
}

/** What is wrong with the list that comes with a kernel. Only npm's own packages with a strong hash are installed. */
export function lockProblems(lock) {
  if (lock?.lockfileVersion !== 3 || typeof lock.packages !== 'object') return ['it has no usable list of packages']
  return Object.entries(lock.packages).filter(([path, entry]) => path !== '' && !entry.inBundle && (
    entry.link || !/^(node_modules\/(@[\w.-]+\/)?[\w.-]+\/?)+$/.test(path) || path.split('/').includes('..')
    || typeof entry.resolved !== 'string' || !entry.resolved.startsWith(NPM) || !/^sha512-[\w+/]+=*$/.test(entry.integrity ?? '')
  )).map(([path]) => `not from npm, or without a hash: ${path}`)
}

/** Where what was installed differs from the list. */
export function differences(lock, installed) {
  const missing = Object.entries(lock.packages).filter(([path, entry]) => path !== '' && !entry.inBundle && !entry.optional && !installed.packages[path])
  const other = Object.entries(installed.packages).filter(([path, entry]) => entry.version !== lock.packages[path]?.version)
  return [...missing.map(([path]) => `missing: ${path}`), ...other.map(([path]) => `not as listed: ${path}`)]
}
