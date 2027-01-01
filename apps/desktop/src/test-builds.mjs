/**
 * Where test versions come from: each Fishball repository has one prerelease on GitHub, built from its branch `staging` and replaced each time.
 * Its `staging.json` says what is there now, with the hash of each file. Nothing of it is on npm; what a kernel lists beside itself still comes from there.
 */
import { CORE, isExact, KERNEL, onThisComputer } from './versions.mjs'

export const GITHUB = 'https://github.com/Areel-Fishball/'
/** The prerelease, in each repository. */
export const TAG = 'staging-build'
const FORMAT = 1
const REPOSITORIES = { core: { repository: 'dsh-fishball', file: CORE }, kernel: { repository: 'fishball-desktop', file: KERNEL } }
const ANSWER_TIMEOUT_MS = 20_000
const MAX_BYTES = 200e6

/** For people: the page with the app itself, as a release or as a test version. */
export const appPage = (test) => `${GITHUB}fishball-desktop/releases/${test ? `tag/${TAG}` : 'latest'}`
/** Another place is for tests only, so it must be on this computer. */
export const buildsUrl = (override) => onThisComputer(override) ?? GITHUB

/** What one repository offers, or undefined when it has no test build that this app understands. */
async function readBuild(base, { repository, file: name }) {
  const folder = `${base}${repository}/releases/download/${TAG}/`
  const response = await fetch(`${folder}staging.json`, { headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS) })
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${repository}`)
  const { format, files } = await response.json()
  const entry = files?.[name]
  const isGood = format === FORMAT && isExact(entry?.version) && /^sha512-[\w+/]+=*$/.test(entry.integrity ?? '') && /^[\w.-]+\.tgz$/.test(entry.file ?? '') && !(entry.size > MAX_BYTES)
  return isGood ? { version: entry.version, dist: { integrity: entry.integrity, url: folder + entry.file } } : undefined
}

/** @returns {Promise<{ core: string, kernel: string, dists: { core: object, kernel: object } } | undefined>} the current test version, if both of its halves are there */
export async function currentTestBuild(base) {
  const [core, kernel] = await Promise.all([readBuild(base, REPOSITORIES.core), readBuild(base, REPOSITORIES.kernel)])
  return core && kernel && { core: core.version, kernel: kernel.version, dists: { core: core.dist, kernel: kernel.dist } }
}
