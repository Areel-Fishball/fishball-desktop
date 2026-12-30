/**
 * Moves the repository to the latest fishball-core and the newest DSH it accepts. See docs/UPGRADE.md.
 *
 *   npm run sync:upstream               update the pins, manifests and lockfile
 *   npm run sync:upstream -- --check    only report: exit code 0 is current, 1 is behind, 2 is a failed check
 *
 * All work happens in a temporary copy. The repository is only written once every check has passed.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { ROOT } from './lib/dsh.mjs'
import { CORE, DSH } from '../apps/desktop/src/versions.mjs'
import { applyVersions, approveScripts, differences, lockProblems, MANIFESTS, render, selectVersions } from './lib/upstream.mjs'

const LOCK = 'package-lock.json'
const REGISTRY = (process.env.npm_config_registry ?? 'https://registry.npmjs.org').replace(/\/$/, '')

async function npmMetadata(name) {
  const response = await fetch(`${REGISTRY}/${name.replace('/', '%2f')}`, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw new Error(`npm answered ${response.status} for ${name}`)
  return response.json()
}

/** Asked from the pinned Electron itself; npm does not say which Node it contains. */
function electronNode(root, pinned) {
  const require = createRequire(join(root, 'package.json'))
  const { version } = require('electron/package.json')
  if (version !== pinned) throw new Error(`Electron ${version} is installed, but ${pinned} is pinned; run npm ci`)
  return execFileSync(require('electron'), ['-p', 'process.versions.node'], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).trim()
}

/** Let npm resolve the new manifests in `folder`. Nothing is installed and no script runs. */
function updateLock(folder) {
  const args = ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund']
  const npm = process.env.npm_execpath
  const [command, prefix] = npm ? [process.execPath, [npm]] : ['npm', []]
  execFileSync(command, [...prefix, ...args], { cwd: folder, stdio: ['ignore', 'ignore', 'pipe'] })
}

/** Write all files, or put the old ones back. */
function writeAll(root, files, write = writeFileSync) {
  const old = Object.keys(files).map((path) => [path, readFileSync(join(root, path))])
  try {
    for (const [path, content] of Object.entries(files)) write(join(root, path), content)
  } catch (error) {
    for (const [path, content] of old) writeFileSync(join(root, path), content)
    throw error
  }
}

/**
 * @param {object} [options] everything but `check` is there for the tests
 * @returns {Promise<{ versions: object, changes: string[], unapproved: string[] }>} `changes` is empty when all is current
 */
export async function syncUpstream({ root = ROOT, check = false, metadata = npmMetadata, readElectronNode = electronNode, lockFile = updateLock, write } = {}) {
  const texts = Object.fromEntries(MANIFESTS.map((path) => [path, readFileSync(join(root, path), 'utf8')]))
  const manifests = Object.fromEntries(Object.entries(texts).map(([path, text]) => [path, JSON.parse(text)]))
  const pinned = manifests['versions.json']
  const versions = await selectVersions({
    metadata,
    nodes: { 'the pinned Node': pinned.node, [`the Node in Electron ${pinned.electron}`]: readElectronNode(root, pinned.electron) },
  })
  const next = applyVersions(manifests, versions)
  const changes = differences(manifests, next)
  if (check || changes.length === 0) return { versions, changes, unapproved: [] }

  const folder = mkdtempSync(join(tmpdir(), 'fishball-sync-'))
  try {
    const put = (path) => {
      mkdirSync(dirname(join(folder, path)), { recursive: true })
      writeFileSync(join(folder, path), render(texts[path], manifests[path], next[path]))
    }
    MANIFESTS.forEach(put)
    if (existsSync(join(root, '.npmrc'))) copyFileSync(join(root, '.npmrc'), join(folder, '.npmrc'))
    // Without the old DSH: its packages ask for each other in one exact version, so npm would find no way from the old ones to the new.
    const old = JSON.parse(readFileSync(join(root, LOCK), 'utf8'))
    for (const path of Object.keys(old.packages)) if (/(^|\/)node_modules\/@deepseek-ai\//.test(path)) delete old.packages[path]
    writeFileSync(join(folder, LOCK), JSON.stringify(old, null, 2) + '\n')
    lockFile(folder)
    const lock = JSON.parse(readFileSync(join(folder, LOCK), 'utf8'))
    const problems = lockProblems(lock, versions)
    if (problems.length > 0) throw new Error(`the new lockfile is not consistent:\n  ${problems.join('\n  ')}`)

    const scripts = approveScripts(next['package.json'].allowScripts, lock)
    next['package.json'].allowScripts = scripts.allowScripts
    put('package.json')
    writeAll(root, Object.fromEntries([...MANIFESTS, LOCK].map((path) => [path, readFileSync(join(folder, path))])), write)
    return { versions, changes: differences(manifests, next), unapproved: scripts.unapproved }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { check: { type: 'boolean', default: false } } })
  try {
    const { versions, changes, unapproved } = await syncUpstream(values)
    console.log(`${CORE} ${versions.core} needs dsh ${versions.range}; newest match: ${DSH} ${versions.dsh}`)
    if (changes.length === 0) console.log('Everything is current.')
    else console.log(`${values.check ? 'Behind upstream' : 'Updated'}:\n  ${changes.join('\n  ')}`)
    if (unapproved.length > 0) console.log(`Install scripts that nobody approved yet, see docs/UPGRADE.md:\n  ${unapproved.join('\n  ')}`)
    if (values.check && changes.length > 0) process.exitCode = 1
  } catch (error) {
    console.error(`Nothing was changed: ${error.stderr?.toString().trim() || error.message}`)
    process.exitCode = 2
  }
}
