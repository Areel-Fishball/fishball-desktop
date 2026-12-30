/** Lockstep versions: which DSH goes with which fishball-core, and what that changes in our manifests. No I/O. */
import { isDeepStrictEqual } from 'node:util'
import semver from 'semver'
import { CORE, DSH } from '../../apps/desktop/src/versions.mjs'

const PLUGINS = ['packages/generic/package.json', 'packages/local-agents/package.json', 'packages/fishball-notifications/package.json', 'packages/local-dsh/package.json']
const WORKSPACES = [...PLUGINS, 'packages/contract/package.json', 'apps/desktop/package.json']
export const MANIFESTS = ['versions.json', 'package.json', 'kernel/profile.json', 'kernel/local-dsh.json', ...WORKSPACES]
/** For the local DSH. It is released together with fishball-core, with the same version. */
const CONNECTOR = 'dsh-agent-connector'

/**
 * What is wrong with the versions in a kernel, or nothing. A version on npm cannot be replaced. The connector is in the kernel, so it is tested with the
 * Fishball of its own version. The kernel may be ahead of the Fishball that it is tested with by a patch, for changes of our own.
 * @param {{ core: string, connector: string, kernel?: string }} versions
 */
export function versionProblem({ core, connector, kernel }) {
  if (connector !== core) return `${CORE} is ${core}, but ${CONNECTOR} is ${connector}. They must have one version.`
  if (kernel && !semver.satisfies(kernel, `~${core}`)) return `The kernel would be ${kernel}, tested with ${CORE} ${core}. Run \`npm run sync:upstream\` once ${CORE} is on npm, or correct \`kernel\` in versions.json: it must be ${core} or a later patch of it.`
  return undefined
}

/**
 * Published DSH versions in a range, newest first, without deprecated ones. Prereleases count, as in DSH's own check of
 * `engines.dsh`. The dist-tags do not: those can lag behind.
 */
export const matchingDsh = (document, range) => Object.keys(document?.versions ?? {})
  .filter((version) => !document.versions[version].deprecated && semver.satisfies(version, range, { includePrerelease: true }))
  .sort(semver.rcompare)

/** The latest fishball-core and the DSH range it asks for. */
export function latestCore(document) {
  const core = document?.['dist-tags']?.latest
  const manifest = document?.versions?.[core]
  if (!manifest) throw new Error(`npm has no latest version of ${CORE}`)
  const range = manifest.engines?.dsh
  if (!range || !semver.validRange(range)) throw new Error(`${CORE}@${core} has no usable engines.dsh`)
  return { core, manifest, range }
}

export function runsOn(node, dsh, manifest) {
  const range = manifest.engines?.node
  if (!range || !semver.validRange(range)) throw new Error(`${DSH}@${dsh} has no usable engines.node`)
  return semver.satisfies(node, range)
}

/**
 * npm does not match a "*" peer with a prerelease, so every peer of fishball-core gets an override.
 * @param {(name: string) => Promise<any>} metadata npm's document for a package
 */
export async function peerOverrides(coreManifest, dsh, dshManifest, metadata) {
  const overrides = {}
  for (const name of Object.keys(coreManifest.peerDependencies ?? {}).sort()) {
    if (name === DSH || name.startsWith(`${DSH}-`)) { overrides[name] = dsh; continue }
    const wanted = dshManifest.dependencies?.[name]
    const version = wanted && semver.maxSatisfying(Object.keys((await metadata(name)).versions ?? {}), wanted)
    if (!version) throw new Error(`cannot tell which ${name} belongs to ${DSH}@${dsh}`)
    overrides[name] = version
  }
  return overrides
}

/** Problems in a lockfile. An override that npm did not follow would mix two DSH versions. */
export function lockProblems(lock, { core, dsh, overrides }) {
  const expected = { ...overrides, [CORE]: core, [DSH]: dsh }
  return Object.entries(expected).flatMap(([name, version]) => {
    const found = Object.entries(lock.packages).filter(([path]) => path.endsWith(`node_modules/${name}`)).map(([, entry]) => entry.version)
    if (found.length === 0) return [`${name} is missing`]
    return found.filter((item) => item !== version).map((item) => `${name} is ${item}, not ${version}`)
  })
}

/**
 * @param {object} options
 * @param {(name: string) => Promise<any>} options.metadata npm's document for a package
 * @param {Record<string, string>} options.nodes each Node that runs DSH, by a name for messages
 */
export async function selectVersions({ metadata, nodes }) {
  const { core, manifest, range } = latestCore(await metadata(CORE))
  const dshDocument = await metadata(DSH)
  const [dsh] = matchingDsh(dshDocument, range)
  if (!dsh) throw new Error(`no published ${DSH} satisfies ${range}, which ${CORE}@${core} needs`)
  const dshManifest = dshDocument.versions[dsh]
  for (const [label, version] of Object.entries(nodes)) {
    if (!runsOn(version, dsh, dshManifest)) throw new Error(`${DSH}@${dsh} needs Node ${dshManifest.engines.node}, but ${label} is ${version}`)
  }
  const overrides = await peerOverrides(manifest, dsh, dshManifest, metadata)
  return { core, dsh, range, overrides }
}

/**
 * The manifests with the selected versions in place.
 * @param {Record<string, any>} manifests parsed, by path
 */
export function applyVersions(manifests, { core, dsh, range, overrides }) {
  const next = structuredClone(manifests)
  const products = new Set([...WORKSPACES.map((path) => next[path].name)])
  const pin = (dependencies = {}) => { for (const name of Object.keys(dependencies)) if (products.has(name)) dependencies[name] = core }

  const { kernel } = next['versions.json']
  Object.assign(next['versions.json'], { kernel: versionProblem({ core, connector: core, kernel }) ? core : kernel, product: core, [CORE]: core, [DSH]: dsh })
  const root = next['package.json']
  root.version = core
  Object.assign(root.dependencies, { [DSH]: dsh, [CORE]: core })
  root.dependencies[CONNECTOR] = core
  next['kernel/local-dsh.json'].dependencies[CONNECTOR] = core
  const connectorOverrides = Object.fromEntries(Object.keys(root.overrides[CONNECTOR])
    .map((name) => [name, name === DSH || name.startsWith(`${DSH}-`) ? dsh : overrides[name]]))
  root.overrides = { ...root.overrides, [CORE]: overrides, [CONNECTOR]: connectorOverrides }
  next['kernel/profile.json'].dependencies[CORE] = core
  pin(next['kernel/profile.json'].dependencies)
  for (const path of WORKSPACES) {
    next[path].version = core
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) pin(next[path][field])
  }
  for (const path of PLUGINS) next[path].engines.dsh = range
  return next
}

/**
 * Bring `allowScripts` to the locked versions. Only packages that were approved before are kept.
 * @returns {{ allowScripts: Record<string, boolean>, unapproved: string[] }}
 */
export function approveScripts(allowScripts, lock) {
  const nameOf = (key) => key.slice(0, key.lastIndexOf('@'))
  const approved = new Map(Object.entries(allowScripts).map(([key, value]) => [nameOf(key), value]))
  const next = {}
  const unapproved = new Set()
  const locked = Object.entries(lock.packages).filter(([, entry]) => entry.hasInstallScript)
    .map(([path, entry]) => ({ name: path.split('node_modules/').at(-1), version: entry.version }))
  for (const [name, value] of approved) for (const item of locked) if (item.name === name) next[`${name}@${item.version}`] = value
  for (const { name, version } of locked) if (!approved.has(name)) unapproved.add(`${name}@${version}`)
  return { allowScripts: next, unapproved: [...unapproved] }
}

/** Every changed value, as `path: old -> new`. */
export function differences(before, after, path = '') {
  if (isDeepStrictEqual(before, after)) return []
  const isObject = (value) => typeof value === 'object' && value !== null
  if (!isObject(before) || !isObject(after)) return [`${path}: ${before ?? '(none)'} -> ${after ?? '(none)'}`]
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .flatMap((key) => differences(before[key], after[key], path ? `${path} > ${key}` : key))
}

/** Write a changed manifest in its own layout where possible. */
export function render(text, before, after) {
  if (isDeepStrictEqual(before, after)) return text
  let edited = text
  const visit = (old, now) => {
    for (const key of Object.keys(old)) {
      if (typeof old[key] === 'object' && old[key] !== null && now?.[key]) visit(old[key], now[key])
      else if (typeof now?.[key] === 'string' && old[key] !== now[key]) {
        const line = (value) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`
        edited = edited.replaceAll(line(old[key]), line(now[key]))
      }
    }
  }
  visit(before, after)
  return isDeepStrictEqual(JSON.parse(edited), after) ? edited : JSON.stringify(after, null, 2) + '\n'
}
