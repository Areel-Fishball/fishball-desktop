#!/usr/bin/env node
/**
 * The npm half of a kernel release, run by .github/workflows/publish.yml (docs/RELEASING.md). Imports nothing from node_modules: `state` runs before `npm ci`.
 *
 *   node scripts/publish-kernel.mjs state               the kernel's version in versions.json, whether npm has it, and what it still needs there. Stops when npm's
 *                                                       `latest` is newer
 *   node scripts/publish-kernel.mjs compare <tarball>   stops when npm has this version with other code: that change needs a new version. Changed text (READMEs, licences,
 *                                                       what a package.json says about its package) is only named: it can wait for the next one
 *   node scripts/publish-kernel.mjs publish <tarball>   publishes it unless npm has this very file, and waits until npm shows it. Stops when a newer version is out,
 *                                                       as when an old failed run is run again: that would move `latest` back
 *
 * In GitHub Actions `state` also sets the step outputs `version`, `publish` and `waits`. npm is never given a token: it exchanges the job's OIDC identity itself
 * (trusted publishing).
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { integrityOf, manifestIn } from './lib/packages.mjs'

const REPO = fileURLToPath(new URL('..', import.meta.url))
const NAME = 'fishball-desktop-kernel'
/** Released from their own repositories, and on npm before the kernel: `npm ci` takes them from there. */
const NEEDS = ['dsh-agent-connector', 'fishball-core']
const REGISTRY = (process.env.RELEASE_REGISTRY ?? 'https://registry.npmjs.org').replace(/\/$/, '')
/** npm says that a new version may take minutes to show. */
const WAIT_MS = Number(process.env.RELEASE_WAIT_MS ?? 15 * 60_000)
const POLL_MS = Number(process.env.RELEASE_POLL_MS ?? 15_000)
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+)(?:\.[0-9A-Za-z-]+)*)?$/
/** Text that may wait for the next version. Any other .md counts as code. */
const TEXT_FILE = /(?:^|\/)(?:(?:README|LICEN[CS]ES?|THIRD_PARTY_NOTICES)(?:\.[\w-]+)*\.(?:md|txt)|LICEN[CS]E)$/
/** The fields of a package.json that change nothing for who installs the package; of the scripts only the install hooks do. */
const TEXT_FIELD = /^(?:\/\/.*|description|keywords|author|contributors|license|repository|homepage|bugs|funding|devDependencies|workspaces|scripts)$/

/** `latest` for x.y.z, `alpha` for x.y.z-alpha.n, `next` for any other prerelease. */
export function distTag(version) {
  const match = VERSION.exec(version)
  if (!match) throw new Error(`not a release version: ${version}`)
  return match[4] === undefined ? 'latest' : match[4] === 'alpha' ? 'alpha' : 'next'
}

/** Whether a's major.minor.patch is lower than b's. */
function isOlder(a, b) {
  const [left, right] = [a, b].map((version) => VERSION.exec(version).slice(1, 4).map(Number))
  const at = left.findIndex((part, index) => part !== right[index])
  return at >= 0 && left[at] < right[at]
}

const inRepo = (file) => JSON.parse(readFileSync(join(REPO, file), 'utf8'))
const kernelVersion = () => inRepo('versions.json').kernel

/** What the registry says now, past every cache; undefined when it does not know it. */
async function ask(path) {
  const response = await fetch(`${REGISTRY}/${path}`, { headers: { 'cache-control': 'no-cache' }, cache: 'no-store' })
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error(`the registry answered ${response.status} for ${path}`)
  return response.json()
}
const published = async (version, name = NAME) => (await ask(`${name}/${version}`))?.dist

/** For a version that is not on npm. */
async function refuseOlder(version) {
  const latest = (await ask(`-/package/${NAME}/dist-tags`))?.latest
  if (latest && isOlder(version, latest)) throw new Error(`version ${version} is older than ${latest}, which is out, so nothing is published. To release this commit, raise the version, \`kernel\` in versions.json.`)
}

async function state() {
  const version = kernelVersion()
  const tag = distTag(version)
  const isOut = Boolean(await published(version))
  if (!isOut) await refuseOlder(version)
  const { dependencies } = inRepo('package.json')
  const waits = []
  for (const name of NEEDS) if (!(await published(dependencies[name], name))) waits.push(`${name}@${dependencies[name]}`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\npublish=${!isOut}\nwaits=${waits.join(' ')}\n`)
  console.log(isOut ? `${NAME} ${version} is already on npm: nothing to publish.` : `${NAME} ${version} is not on npm yet, to publish under the dist-tag ${tag}.`)
  if (waits.length) console.log(`Publish ${waits.join(' and ')} first, from their own repositories.`)
}

/** npm signs provenance only for a package that names the repository that publishes it, case included. GitHub says which one that is; elsewhere it is the root manifest's. */
const ownRepository = () => process.env.GITHUB_REPOSITORY ? `git+https://github.com/${process.env.GITHUB_REPOSITORY}.git` : inRepo('package.json').repository.url

function readTarball(file) {
  const { name, version, repository } = manifestIn(file)
  const expected = [kernelVersion(), ownRepository()]
  if (name !== NAME || version !== expected[0] || repository?.url !== expected[1]) throw new Error(`${file} holds ${name} ${version} from ${repository?.url}, not ${NAME} ${expected.join(' from ')}`)
  const data = readFileSync(file)
  return { data, version, integrity: integrityOf(data) }
}

/** path → content of each file in a tarball. Two packages of the same files may differ in their times. */
function filesIn(data) {
  const folder = mkdtempSync(join(tmpdir(), 'publish-'))
  try {
    execFileSync('tar', ['-xzf', '-', '-C', folder], { input: data })
    return new Map(readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name)).map((file) => [relative(join(folder, 'package'), file), readFileSync(file)]))
  } finally { rmSync(folder, { recursive: true, force: true }) }
}

/** What a package.json says to npm and Node, without its text. */
function manifestCode(data) {
  const { scripts = {}, ...fields } = JSON.parse(data)
  return JSON.stringify([Object.entries(fields).filter(([field]) => !TEXT_FIELD.test(field)).sort(), ['preinstall', 'install', 'postinstall'].map((name) => scripts[name])])
}

/** Whether a file that differs differs in text only. One side is undefined when only the other has the file. */
const isText = (file, before, after) => TEXT_FILE.test(file) || (basename(file) === 'package.json' && Boolean(before && after) && manifestCode(before) === manifestCode(after))

async function compare(file) {
  const { data, version, integrity } = readTarball(file)
  const dist = await published(version)
  if (!dist) return console.log(`${NAME} ${version} is not on npm yet: nothing to compare.`)
  if (dist.integrity !== integrity) {
    const response = await fetch(dist.tarball)
    if (!response.ok) throw new Error(`the registry answered ${response.status} for ${dist.tarball}`)
    const [before, after] = [filesIn(Buffer.from(await response.arrayBuffer())), filesIn(data)]
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter((name) => !(before.get(name) && after.get(name)?.equals(before.get(name))))
    const code = changed.filter((name) => !isText(name, before.get(name), after.get(name)))
    if (code.length) throw new Error(`npm has ${NAME} ${version} with other code, so this change reaches nobody: raise the version, \`kernel\` in versions.json\n  ${code.join('\n  ')}`)
    if (changed.length) return console.log(`Only text differs from ${NAME} ${version} on npm. It goes out with the next version:\n  ${changed.join('\n  ')}`)
  }
  console.log(`Nothing in ${NAME} ${version} differs from npm.`)
}

async function publish(file) {
  const { version, integrity } = readTarball(file)
  const same = (dist) => {
    if (dist && dist.integrity !== integrity) throw new Error(`${NAME} ${version} is already on npm as another file: raise \`kernel\` in versions.json`)
    return Boolean(dist)
  }
  if (same(await published(version))) return console.log(`${NAME} ${version} is on npm, the same file.`)
  await refuseOlder(version)
  execFileSync('npm', ['publish', file, '--tag', distTag(version), '--access', 'public', '--registry', REGISTRY, '--ignore-scripts'], { stdio: 'inherit' })
  const end = Date.now() + WAIT_MS
  while (!same(await published(version))) {
    if (Date.now() > end) throw new Error(`${NAME} ${version} is published, but npm does not show it after ${WAIT_MS} ms: re-run later`)
    await sleep(POLL_MS)
  }
  console.log(`${NAME} ${version} is live.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, file, ...more] = process.argv.slice(2)
  const run = { state: !file && state, compare: file && compare, publish: file && publish }[command]
  if (!run || more.length) {
    console.error('Usage: node scripts/publish-kernel.mjs state | compare <tarball> | publish <tarball>')
    process.exitCode = 64
  } else await run(file && resolve(file)).catch((error) => { console.error(`STOP: ${error.message}`); process.exitCode = 1 })
}
