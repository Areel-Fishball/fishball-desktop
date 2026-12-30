/**
 * Whether the kernel package works on this system: puts the shell into a folder, lets its own update process download and check the kernel, loads
 * every native library, opens the window on that kernel, and quits. All in a new, empty home. For Windows and Linux; the Mac has `smoke:app`.
 * Needs `npm run package:kernel`: that kernel and the fishball-core of this checkout come from a registry on this computer, and all that belongs to it from npm.
 *
 *   node test/platform/kernel-trial.mjs <unpacked Electron> <folder for the results>
 *
 * It ends with 1 when a step failed. `result.json` has no path or name of this computer's user in it.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { release, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { APP_NAME, appPaths, PRODUCT_NAME } from '../../apps/desktop/src/paths.mjs'
import { bareEnvironment, temporaryHome } from '../../apps/desktop/src/platform.mjs'
import { listProcesses, treeOf } from '../../apps/desktop/src/processes.mjs'
import { findRuntime, nextRuntime, readJson } from '../../apps/desktop/src/runtimes.mjs'
import { ROOT } from '../../scripts/lib/dsh.mjs'
import { kernelRegistry, packedPair } from '../../scripts/lib/kernel-registry.mjs'

const [electron, results] = process.argv.slice(2).map((path) => resolve(path))
if (!results) { console.error('usage: kernel-trial.mjs <unpacked Electron> <folder for the results>'); process.exit(2) }
const windows = process.platform === 'win32'
const registry = await kernelRegistry(packedPair())
const PASSED_ON = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'DISPLAY', 'XAUTHORITY']

mkdirSync(results, { recursive: true })
const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'fishball-trial-')))
const home = join(temp, 'home')
// The name with a space, for the folder and the program, as on the Mac.
const bundle = join(temp, PRODUCT_NAME)
const app = join(bundle, 'resources/app')
const program = join(bundle, windows ? `${APP_NAME}.exe` : PRODUCT_NAME)
const env = {
  ...temporaryHome(home), TMPDIR: tmpdir(), DSH_AGENTS_HOME: join(home, 'agents'),
  ...Object.fromEntries(PASSED_ON.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))),
}
const paths = appPaths(env)
const report = { system: `${process.platform} ${release()} ${process.arch}`, steps: [] }
const save = () => writeFileSync(join(results, 'result.json'), JSON.stringify(report, null, 2) + '\n')

async function step(name, run) {
  const started = Date.now()
  const entry = { name, ok: false, seconds: 0 }
  report.steps.push(entry)
  try { entry.detail = await run(); entry.ok = true } catch (error) { entry.error = String(error.message ?? error).replaceAll(temp, '<temp>') }
  entry.seconds = Math.round((Date.now() - started) / 100) / 10
  console.log(`${entry.ok ? 'ok  ' : 'FAIL'}  ${name} (${entry.seconds} s)${entry.detail ? `: ${JSON.stringify(entry.detail)}` : ''}${entry.error ? `: ${entry.error}` : ''}`)
  save()
  return entry.ok
}
async function waitFor(what, timeout, condition) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(250)) { const value = await condition(); if (value) return value }
  throw new Error(`timed out: ${what}`)
}
const powershell = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', env: bareEnvironment() }).trim()

/** What a PC of a user would have on, too. */
function protection() {
  if (!windows) return 'only on Windows'
  // In one PowerShell, as each start of it took up to 20 s here.
  const { state, ...found } = JSON.parse(powershell(`$s = Get-MpComputerStatus; $p = Get-MpPreference; [pscustomobject]@{
    edition = (Get-CimInstance Win32_OperatingSystem).Caption
    state = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\CI\\Policy' -ErrorAction SilentlyContinue).VerifiedAndReputablePolicyState
    defender = $s.AMServiceEnabled; realTime = $s.RealTimeProtectionEnabled; excludedPaths = @($p.ExclusionPath).Where({ $_ }).Count } | ConvertTo-Json`))
  // 1 is on, and 2 is the first days, in which it only watches. No value: this Windows does not have it.
  return { ...found, smartAppControl: { 0: 'off', 1: 'on', 2: 'evaluation' }[state] ?? 'not there' }
}

function assemble() {
  mkdirSync(home, { recursive: true })
  for (const folder of [env.APPDATA, env.LOCALAPPDATA]) if (folder) mkdirSync(folder, { recursive: true })
  cpSync(electron, bundle, { recursive: true, verbatimSymlinks: true })
  renameSync(join(bundle, windows ? 'electron.exe' : 'electron'), program)
  for (const folder of ['src', 'lib', 'bin', 'bin-windows']) cpSync(join(ROOT, 'apps/desktop', folder), join(app, folder), { recursive: true })
  const { name, productName, desktopName, version, type, main } = readJson(join(ROOT, 'apps/desktop/package.json'))
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name, productName, desktopName, version, type, main, build: 'trial' }))
  // The shell uses it before there is a kernel.
  cpSync(join(ROOT, 'node_modules/semver'), join(app, 'node_modules/semver'), { recursive: true })
  mkdirSync(paths.root, { recursive: true })
}

/** The update process of the app itself, started as the app starts it. */
async function download() {
  const child = spawn(program, [join(app, 'src/update-worker.mjs')], {
    cwd: paths.root,
    env: {
      ...env, ELECTRON_RUN_AS_NODE: '1', NODE_USE_ENV_PROXY: '1',
      FISHBALL_UPDATE: JSON.stringify({ app, registry: `${registry.url}/`, build: 'trial', mode: 'first' }),
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  let log = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { log += chunk; process.stdout.write(chunk) })
  let result
  child.on('message', (message) => { result = message })
  const code = await new Promise((done, fail) => { child.once('close', done); child.once('error', fail) })
  writeFileSync(join(results, 'update.log'), log.replaceAll(temp, '<temp>'))
  assert.equal(result?.kind, 'staged', `${JSON.stringify(result)}, exit code ${code}`)
  return { version: result.version }
}

const kernel = () => findRuntime(paths, nextRuntime(paths), readElectronNode())
let electronNode
const readElectronNode = () => electronNode ??= execFileSync(program, ['-p', 'process.versions.node'], { encoding: 'utf8', env: { ...env, ELECTRON_RUN_AS_NODE: '1' } }).trim()

/** From the head of a file: a library for this system and processor. */
function isForThisComputer(file) {
  const bytes = readFileSync(file)
  if (!windows) return bytes.length > 20 && bytes.readUInt32BE(0) === 0x7f454c46 && bytes.readUInt16LE(18) === { arm64: 183, x64: 62 }[process.arch]
  if (bytes.length < 64 || bytes.readUInt16BE(0) !== 0x4d5a) return false
  const head = bytes.readUInt32LE(0x3c)
  return bytes.length > head + 6 && bytes.readUInt32BE(head) === 0x50450000 && bytes.readUInt16LE(head + 4) === { arm64: 0xaa64, x64: 0x8664 }[process.arch]
}

/** Each in a process of its own, so that one that ends the process does not hide the rest. */
function loadLibraries() {
  const { packages } = kernel()
  const all = globSync('**/*.{node,dll,exe}', { cwd: packages }).filter((file) => !file.includes('musl') && isForThisComputer(join(packages, file)))
  const failed = {}
  const libraries = all.filter((file) => file.endsWith('.node'))
  for (const file of libraries) {
    try {
      execFileSync(program, ['-e', 'process.dlopen({ exports: {} }, process.argv[1])', join(packages, file)], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'pipe', timeout: 60_000 })
    } catch (error) { failed[file.replaceAll('\\', '/')] = /^\w*Error.*$/m.exec(String(error.stderr))?.[0].replaceAll(temp, '<temp>') ?? `exit code ${error.status}` }
  }
  const signatures = windows ? JSON.parse(powershell(`@(Get-ChildItem -Path '${packages}' -Recurse -File -Include *.node,*.dll,*.exe -ErrorAction SilentlyContinue | Get-AuthenticodeSignature | Group-Object Status | ForEach-Object { [pscustomobject]@{ status = "$($_.Name)"; count = $_.Count } }) | ConvertTo-Json`)) : undefined
  const search = globSync(windows ? '@vscode/ripgrep*/**/rg.exe' : '@vscode/ripgrep*/**/rg', { cwd: packages }).find((file) => isForThisComputer(join(packages, file)))
  const ripgrep = search && execFileSync(join(packages, search), ['--version'], { encoding: 'utf8' }).split('\n')[0].trim()
  const longest = Math.max(...readdirSync(packages, { recursive: true }).map((file) => join(packages, file).length))
  assert.deepEqual(failed, {})
  assert.ok(libraries.length > 0 && ripgrep)
  return { native: all.length, loaded: libraries.length, signatures, ripgrep, longestPath: longest }
}

async function debug(url) {
  const socket = new WebSocket(url)
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error('no debugging connection')) })
  const replies = new Map()
  socket.onmessage = ({ data }) => { const { id, ...reply } = JSON.parse(data); replies.get(id)?.(reply); replies.delete(id) }
  let last = 0
  const send = (method, params = {}) => new Promise((done) => { const id = ++last; replies.set(id, done); socket.send(JSON.stringify({ id, method, params })) })
  return { send, evaluate: async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value, close: () => socket.close() }
}

async function openWindow(number) {
  const started = Date.now()
  const child = spawn(program, ['--remote-debugging-port=0', '--inspect=127.0.0.1:0', '--disable-gpu', '--lang=en-US', ...(!windows && process.getuid() === 0 ? ['--no-sandbox'] : [])], {
    env: { ...env, FISHBALL_REGISTRY: 'http://127.0.0.1:9' }, stdio: ['ignore', 'ignore', 'pipe'],
  })
  let output = ''
  child.stderr.on('data', (chunk) => { output += chunk })
  const exited = new Promise((done) => child.once('exit', (code, signal) => done(signal ?? code)))
  const portFile = join(paths.userData, 'DevToolsActivePort')
  rmSync(portFile, { force: true })
  let seen = []
  try {
    const target = await waitFor('the page of the host', 180_000, async () => {
      if (child.exitCode !== null) throw new Error(`the app ended with ${child.exitCode}`)
      if (!existsSync(portFile)) return undefined
      const targets = await fetch(`http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}/json/list`).then((response) => response.json(), () => [])
      return targets.find((item) => item.type === 'page' && item.url.startsWith('http://127.0.0.1:'))
    })
    const page = await debug(target.webSocketDebuggerUrl)
    await waitFor('Fishball is loaded', 90_000, () => page.evaluate(`document.documentElement.hasAttribute('data-fishball-page') && !!document.querySelector('[data-fishball-nav=fishball]')`))
    const seconds = Math.round((Date.now() - started) / 100) / 10
    const sessions = await page.evaluate(`fetch('/api/local-agents/sessions').then((response) => response.status)`)
    await sleep(2_000)
    const { result } = await page.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(results, `window-${number}.png`), Buffer.from(result.data, 'base64'))
    page.close()
    assert.equal(sessions, 200)
    seen = treeOf(await listProcesses(), child.pid)
    const main = await debug(/ws:\/\/127\S+/.exec(output)[0])
    const quitAt = Date.now()
    // Later, so that we are gone by then: a process does not end while a debugger is connected.
    await main.evaluate(`setTimeout(() => process.getBuiltinModule('module').createRequire(${JSON.stringify(join(app, 'src/main.mjs'))})('electron').app.quit(), 500); 1`)
    main.close()
    const code = await Promise.race([exited, sleep(30_000, 'timeout', { ref: false })])
    assert.equal(code, 0, 'the app quits normally')
    const quitSeconds = Math.round((Date.now() - quitAt) / 100) / 10
    const now = await listProcesses()
    const left = seen.filter((item) => now.some((other) => other.pid === item.pid && other.started === item.started))
    assert.deepEqual(left.map((item) => item.path.replaceAll(temp, '<temp>')), [], 'nothing is left running')
    assert.equal(readJson(paths.currentFile).ready, true, 'the downloaded kernel is the one that ran')
    return { secondsToPage: seconds, quitSeconds, processes: seen.length }
  } catch (error) {
    for (const text of [output, existsSync(paths.hostLog) ? readFileSync(paths.hostLog, 'utf8') : '']) console.log(text.replaceAll(temp, '<temp>').split('\n').slice(-30).join('\n'))
    throw error
  } finally {
    writeFileSync(join(results, `app-${number}.log`), output.replaceAll(temp, '<temp>'))
    if (existsSync(paths.hostLog)) writeFileSync(join(results, `host-${number}.log`), readFileSync(paths.hostLog, 'utf8').replaceAll(temp, '<temp>'))
    if (child.exitCode === null) {
      const tree = treeOf(await listProcesses(), child.pid)
      child.kill('SIGKILL')
      for (const { pid } of tree) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
    }
  }
}

function blocked() {
  if (!windows) return 'only on Windows'
  // What Windows refused to load from our folder, and what Defender found there. Only events since this trial began.
  const since = new Date(startedAt).toISOString()
  const events = (log, ids) => (`@(Get-WinEvent -FilterHashtable @{ LogName = '${log}'; Id = ${ids}; StartTime = [datetime]::Parse('${since}') } -ErrorAction SilentlyContinue | Where-Object { $_.Message -like '*fishball-trial*' }).Count`)
  const found = JSON.parse(powershell(`[pscustomobject]@{ codeIntegrity = ${events('Microsoft-Windows-CodeIntegrity/Operational', '3033,3076,3077')}
    defender = ${events('Microsoft-Windows-Windows Defender/Operational', '1006,1015,1116,1117')} } | ConvertTo-Json`))
  assert.deepEqual(found, { codeIntegrity: 0, defender: 0 })
  return found
}

const startedAt = Date.now()
try {
  await step('what protects this system', protection)
  const ready = await step('the shell without a kernel', assemble)
    && await step('the app downloads and checks the newest kernel', download)
  if (ready) {
    await step('the window opens on that kernel', () => openWindow(1))
    await step('every native library loads', loadLibraries)
    await step('and once more', () => openWindow(2))
  }
  await step('nothing was blocked', blocked)
} finally {
  save()
  registry.close()
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
}
process.exit(report.steps.every((item) => item.ok) ? 0 : 1)
