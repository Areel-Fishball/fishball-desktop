/**
 * End-to-end check of the built overlay, in temporary homes only. Runs two profiles at once:
 * the shipped one, and one without fishball-generic to prove that bundle is removable.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { detachedFrom, listProcesses, ownFolders, withoutClients } from '../apps/desktop/src/processes.mjs'
import { buildProfile } from './build-profile.mjs'
import { track } from './lib/cleanup.mjs'
import { ROOT, spawnDsh } from './lib/dsh.mjs'

const BOOT_TIMEOUT_MS = 45_000
const EXIT_TIMEOUT_MS = 10_000
const GENERIC = 'fishball-generic'
/** Fishball has none of these in its profile. The kernel brings the connector for the local DSH alone. */
const FORBIDDEN = /^(dsh-agent-connector|dsh-connector.*|dsh-instance)$/
const FOR_LOCAL_DSH = ['dsh-agent-connector']
const SESSIONS = '/api/local-agents/sessions'
/** fishball-core switches off a row that only a hosted Fishball has. */
const EXPECTED_MISSING_ROWS = ['dsh-instance']

const log = (scenario, message) => console.log(`ok   ${scenario}: ${message}`)

/** Every installed package name, nested copies included. */
function installedPackages(modules) {
  if (!existsSync(modules)) return []
  return readdirSync(modules).flatMap((entry) => {
    if (entry.startsWith('.')) return []
    const names = entry.startsWith('@') ? readdirSync(join(modules, entry)).map((name) => `${entry}/${name}`) : [entry]
    return names.flatMap((name) => [name, ...installedPackages(join(modules, name, 'node_modules'))])
  })
}

/** Top-level rows of a `--dump-config` print, by id. */
function rowsOf(dump) {
  const blocks = dump.split(/^- /m).slice(1)
  return new Map(blocks.map((block) => [/^\s*id: ['"]?([^'"\s]+)/m.exec(block)?.[1], block]))
}

const isOff = (row) => /^ {2}disabled: true$/m.test(row)

/** Rows our patch switches off, read from the patch itself. */
const switchedOff = [...readFileSync(join(ROOT, 'packages/generic/cordis.patch.yml'), 'utf8')
  .matchAll(/^- \{ id: ([\w-]+), disabled: true \}$/gm)].map((match) => match[1])

/** Only what a process needs: no DSH, DeepSeek or proxy settings from the caller's shell. */
function cleanEnv(temp) {
  const home = join(temp, 'home')
  mkdirSync(home, { recursive: true })
  return { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR ?? tmpdir(), HOME: home, USERPROFILE: home, DSH_AGENTS_HOME: join(temp, 'agents') }
}

function collect(child) {
  const output = { stdout: '', stderr: '' }
  child.stdout.on('data', (chunk) => { output.stdout += chunk })
  child.stderr.on('data', (chunk) => { output.stderr += chunk })
  return output
}

const exited = (child) => child.exitCode !== null || child.signalCode !== null

async function waitFor(condition, timeout, failure) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(100)) {
    const value = await condition()
    if (value) return value
  }
  throw new Error(failure())
}

/** The process and everything below it, by parent links. */
function processTree(pid) {
  const table = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number))
  const tree = [pid]
  for (const parent of tree) for (const [child, ppid] of table) if (ppid === parent) tree.push(child)
  return tree
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' }
}

async function checkConfig(scenario, home, env, generic) {
  const child = spawnDsh({ dshHome: home, env, args: ['--dump-config'] })
  const output = collect(child)
  const [code] = await new Promise((done) => child.on('close', (...result) => done(result)))
  assert.equal(code, 0, `--dump-config failed: ${output.stderr}`)
  const rows = rowsOf(output.stdout)

  assert.ok(rows.has('fishball-local-agents') && rows.has('fishball-core'), 'our rows are composed')
  assert.equal(rows.has(GENERIC), generic)
  assert.ok(!isOff(rows.get('llm-pi-ai')), 'generic providers stay available')
  for (const id of switchedOff) {
    assert.ok(rows.has(id), `${id} is still a DSH row`)
    assert.equal(isOff(rows.get(id)), generic, `${id} is ${generic ? 'off' : 'back'}`)
  }
  for (const id of ['ui-cua', 'cua-runtime']) assert.ok(isOff(rows.get(id)), `computer use is off: ${id}`)
  assert.ok(rows.has('fishball-computer-use-off') && !isOff(rows.get('fishball-computer-use-off')), 'its instructions are withdrawn')
  assert.equal(/provider: deepseek/.test(rows.get('agent-default-model')), !generic, 'the default model')
  const missing = [...output.stderr.matchAll(/entry "([^"]+)" not found/g)].map((match) => match[1])
  assert.deepEqual(missing, EXPECTED_MISSING_ROWS, 'every other patched row exists')
  log(scenario, `composed config, ${switchedOff.length} DeepSeek rows ${generic ? 'off' : 'back'}, computer use off`)
}

async function checkHost(scenario, home, env) {
  const child = spawnDsh({ dshHome: home, env, args: ['--no-open', '--host', '127.0.0.1', '--port', '0'], detached: true })
  track(child.pid)
  const output = collect(child)
  let tree = [child.pid]
  try {
    const url = await waitFor(
      () => {
        if (exited(child)) throw new Error(`the host exited early: ${output.stderr}`)
        return /http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/.exec(output.stdout)?.[0]
      },
      BOOT_TIMEOUT_MS,
      () => `the host did not start: ${output.stderr}`,
    )
    const { origin } = new URL(url)
    log(scenario, 'the host boots')

    assert.equal((await fetch(origin + SESSIONS)).status, 401, 'no login')
    const login = await fetch(url, { redirect: 'manual' })
    const cookie = login.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
    const response = await fetch(origin + SESSIONS, { headers: { cookie } })
    assert.equal(response.status, 200, 'with login')
    assert.ok(Array.isArray((await response.json()).sessions))
    const page = await (await fetch(origin, { headers: { cookie } })).text()
    assert.match(page, /fishball-local-agents\/client\.js/, 'the page loads our browser half')
    log(scenario, 'route answers 401 without login and 200 with it')

    tree = processTree(child.pid)
    child.kill('SIGTERM')
    await waitFor(() => exited(child), EXIT_TIMEOUT_MS, () => 'the host did not stop on SIGTERM')
    assert.equal(child.exitCode, 0, `exit code; stderr: ${output.stderr}`)
    await waitFor(() => !tree.some(isAlive), 2_000, () => `orphaned processes: ${tree.filter(isAlive)}`)
    await assert.rejects(fetch(origin), 'the port is closed')
    log(scenario, `stopped, no orphan (${tree.length} process(es) checked)`)
  } finally {
    if (!exited(child)) tree = [...new Set([...tree, ...processTree(child.pid)])]
    for (const pid of tree.filter(isAlive)) { try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ } }
  }
}

async function runScenario(scenario, without) {
  const temp = mkdtempSync(join(tmpdir(), 'fishball-smoke-'))
  try {
    const home = join(temp, 'dsh')
    const env = cleanEnv(temp)
    const profile = await buildProfile(home, { without })
    const forbidden = installedPackages(join(ROOT, 'node_modules')).filter((name) => FORBIDDEN.test(name) && !FOR_LOCAL_DSH.includes(name))
    assert.deepEqual(forbidden, [], 'the connector for the local DSH, and no other connector or instance package')
    assert.ok(!installedPackages(join(profile, 'node_modules')).some((name) => FORBIDDEN.test(name)), "none in Fishball's profile")
    log(scenario, "no connector or instance package is in Fishball's profile")
    await checkConfig(scenario, home, env, !without.includes(GENERIC))
    await checkHost(scenario, home, env)
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
  }
}

for (const dir of ['generic', 'local-agents']) {
  assert.ok(existsSync(join(ROOT, 'packages', dir, 'lib/client.js')), 'run npm run build first')
}
assert.ok(switchedOff.length > 0, 'the generic patch lists rows')

/**
 * Detached processes that nobody uses. Browser tests, the dev server and other hosts of this checkout may run at the
 * same time; theirs have a parent, and the helper that all hosts share stays connected to them.
 */
const folders = ownFolders(realpathSync(join(ROOT, 'node_modules')))
const since = Math.floor(Date.now() / 1000) * 1000
const results = await Promise.allSettled([runScenario('shipped profile', []), runScenario('without fishball-generic', [GENERIC])])
const leftovers = async () => process.platform === 'darwin' ? withoutClients(detachedFrom(await listProcesses(), folders, since)) : []
let left
results.push(...await Promise.allSettled([
  waitFor(async () => (left = await leftovers()).length === 0, EXIT_TIMEOUT_MS, () => `processes left running: ${left.map((item) => item.pid)}`)
    .then(() => log('both', 'no detached helper is left')),
]))
for (const result of results) if (result.status === 'rejected') console.error('FAIL', result.reason)
process.exitCode = results.some((result) => result.status === 'rejected') ? 1 : 0
