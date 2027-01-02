/**
 * The whole life of the app, from its real installer: install, first start with its download, the
 * first-run guide with a local DSH and one task for it, the installer once more while the app runs, quit, and uninstall. Its steps depend on each other, so it ends at the first that fails.
 * `scripts/bundle-installer-trial.mjs` puts all it needs into a folder, so that it runs on a computer without this repository:
 *
 *   node test/platform/installer-trial.mjs <folder for the results>
 *
 * It installs into the real system and uses the real home of its user, so run it only on a computer that is thrown away. On Linux it runs as root and
 * starts the app as the user in TRIAL_USER. On a Mac, where the app has no installer, it copies the app to /Applications, and leaves out the installer once more. With TRIAL_UPDATE=1 it starts with
 * the older kernel and updates it first, which takes as long as the first download. With TRIAL_MINUTES it stops itself after that time with the code 3, which says that the computer was too
 * slow, and not that the app failed. The model is one of ours on this computer. Kernels come from a registry on this computer, and what belongs to them from npm.
 * With TRIAL_REGISTRY=npm all comes from npm, as for a user: for the files of a release, once their kernel and fishball-core are there.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, existsSync, globSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { cpus, homedir, release, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { APP_NAME, appPaths, PRODUCT_NAME } from '../../apps/desktop/src/paths.mjs'
import { bareEnvironment } from '../../apps/desktop/src/platform.mjs'
import { listProcesses } from '../../apps/desktop/src/processes.mjs'
import { pairId } from '../../apps/desktop/src/versions.mjs'
import { kernelRegistry, readPackages } from '../../scripts/lib/kernel-registry.mjs'
import { modelRows, workingModel } from '../local-dsh/model.mjs'

const windows = process.platform === 'win32'
const mac = process.platform === 'darwin'
const here = import.meta.dirname
const [results] = process.argv.slice(2).map((path) => resolve(path))
if (!results) { console.error('usage: installer-trial.mjs <folder for the results>'); process.exit(2) }
mkdirSync(results, { recursive: true })
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))

const installer = join(here, globSync(windows ? '*-setup.exe' : mac ? '*.app' : '*.deb', { cwd: here })[0])
const packages = readPackages(here)
const [kernels, cores] = [Object.keys(packages.kernels), Object.keys(packages.cores)]
const withUpdate = process.env.TRIAL_UPDATE === '1'
/** What is installed: a core and a kernel. There may be one core for both kernels. */
const older = pairId(cores[0], kernels[0])
/** An address is for trying this itself. The app takes only one on this computer, and npm for anything else. */
const outside = process.env.TRIAL_REGISTRY
if (outside && withUpdate) throw new Error('only the registry of this trial has an older kernel')
// The first is the one of this checkout, when the folder was made without an earlier kernel. The other is then made up, and not on npm.
const newest = outside ? older : pairId(cores.at(-1), kernels.at(-1))
const first = withUpdate ? older : newest
const registry = outside ? { url: outside, close() {} } : await kernelRegistry(packages, withUpdate ? { latest: kernels[0], latestCore: cores[0] } : {})

/** Who uses the app. */
const user = windows ? undefined : mac ? { uid: process.getuid(), gid: process.getgid(), home: homedir() } : (() => {
  const [, , uid, gid, , home] = execFileSync('getent', ['passwd', process.env.TRIAL_USER ?? 'nobody'], { encoding: 'utf8' }).trim().split(':')
  return { uid: Number(uid), gid: Number(gid), home }
})()
const PASSED_ON = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'DISPLAY', 'XAUTHORITY']
const env = {
  ...bareEnvironment(), ...user && { HOME: user.home, TMPDIR: mac ? tmpdir() : '/tmp' }, FISHBALL_REGISTRY: registry.url,
  ...Object.fromEntries(PASSED_ON.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]]))),
}
const paths = appPaths(env)
const folder = windows ? join(process.env.LOCALAPPDATA, 'Programs', APP_NAME) : mac ? `/Applications/${PRODUCT_NAME}.app` : `/opt/${APP_NAME}`
const program = join(folder, windows ? `${APP_NAME}.exe` : mac ? `Contents/MacOS/${PRODUCT_NAME}` : APP_NAME)
const shell = join(folder, mac ? 'Contents/Resources/app' : 'resources/app')
if (mac && [folder, paths.root].some((path) => existsSync(path))) throw new Error('There is a Fishball on this Mac already. Run this only on one that is thrown away.')

/** A provider is there already. Choosing its model is part of the guide. */
const project = join(user?.home ?? tmpdir(), 'trial-project')
const model = await workingModel({ folder: project })
for (const dir of [paths.root, paths.dshHome, join(paths.dshHome, 'profiles'), join(paths.dshHome, 'profiles/fishball'), project]) mkdirSync(dir, { recursive: true })
writeFileSync(join(paths.dshHome, 'profiles/fishball/cordis.patch.yml'), JSON.stringify([modelRows(model.url)[0]]))
writeFileSync(join(paths.dshHome, '.credentials.yaml'), 'version: 1\nrefs:\n  MINE_KEY: sk-stand-in\n', { mode: 0o600 })
if (user && !mac) execFileSync('chown', ['-R', `${user.uid}:${user.gid}`, project, ...globSync(['.local', '.config'], { cwd: user.home }).map((name) => join(user.home, name))])

/** A stand-in for Codex, on the PATH that only the user's shell adds on Linux and on a Mac. It writes down which home it was given. */
const AGENT_VERSION = '0.180.0'
const agent = { bin: join(user?.home ?? process.env.USERPROFILE, 'bin'), told: join(user?.home ?? process.env.USERPROFILE, 'trial-agent-home') }
mkdirSync(agent.bin, { recursive: true })
if (windows) {
  writeFileSync(join(agent.bin, 'codex.cmd'), `@echo off\r\n>"${agent.told}" echo %USERPROFILE%\r\necho codex-cli ${AGENT_VERSION}\r\n`)
  env.PATH = `${env.PATH};${agent.bin}`
} else {
  writeFileSync(agent.told, '')
  execFileSync('chown', [`${user.uid}:${user.gid}`, agent.told])
  if (mac) for (const file of ['.zprofile', '.bash_profile']) appendFileSync(join(user.home, file), '\nexport PATH="$HOME/bin:$PATH"\n')
  writeFileSync(join(agent.bin, 'codex'), `#!/bin/sh\nprintf %s "$HOME" > ${agent.told}\necho codex-cli ${AGENT_VERSION}\n`, { mode: 0o755 })
}

const report = { system: `${process.platform} ${release()}`, steps: [], seen: [] }
const hidden = (text) => String(text).replaceAll(env.HOME ?? process.env.USERPROFILE, '<home>')
async function step(name, run) {
  const started = Date.now()
  const entry = { name, ok: false }
  report.steps.push(entry)
  try { entry.detail = await run(); entry.ok = true } catch (error) { entry.error = hidden(error.message ?? error) }
  entry.seconds = Math.round((Date.now() - started) / 100) / 10
  console.log(`${entry.ok ? 'ok  ' : 'FAIL'}  ${name} (${entry.seconds} s)${entry.detail ? `: ${JSON.stringify(entry.detail)}` : ''}${entry.error ? `: ${entry.error}` : ''}`)
  writeFileSync(join(results, 'result.json'), JSON.stringify(report, null, 2) + '\n')
  if (!entry.ok) throw new Error(name)
}
/** GitHub shows this on the page of the run, so that one sees there what a red run means. */
function summarize(result) {
  const lines = [`### ${withUpdate ? 'Update' : 'First installation'} on ${process.platform}: ${result}`, '', '| Step | Seconds |', '|---|---|', ...report.steps.map(({ name, ok, seconds }) => `| ${ok ? '' : '**Not finished:** '}${name} | ${seconds ?? ''} |`), '', `This computer: ${report.speed}`]
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`)
}
/** How fast it writes many small files, which is what the first download does. The computers at GitHub differ by a factor of two. */
function measure() {
  const place = join(paths.root, 'trial-speed')
  mkdirSync(place, { recursive: true })
  const started = Date.now()
  for (let index = 0; index < 3000; index++) writeFileSync(join(place, `${index}.js`), `export const value = ${index}\n`.repeat(100))
  const written = Date.now() - started
  rmSync(place, { recursive: true, force: true })
  return `${cpus().length} × ${cpus()[0].model.trim()}, 3000 small files in ${(written / 1000).toFixed(2)} s`
}
async function waitFor(what, timeout, condition) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(250)) { const value = await condition(); if (value) return value }
  throw new Error(`timed out: ${what}`)
}
const powershell = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', env: bareEnvironment() }).trim()

/** The whole screen, with the frame of the window. macOS may refuse it, or ask a question that nobody answers, so once is enough. */
let noPictures = false
function picture(name) {
  if (noPictures) return
  const file = join(results, `${name}.png`)
  try {
    if (windows) powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size); $i.Save('${file}')`)
    else if (mac) execFileSync('/usr/sbin/screencapture', ['-x', file], { stdio: 'ignore', timeout: 20_000 })
    else execFileSync('import', ['-window', 'root', file], { stdio: 'ignore' })
  } catch (error) { noPictures = mac; console.log(`no picture: ${error.message}`) }
}

async function debug(url) {
  const socket = new WebSocket(url)
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error('no debugging connection')) })
  const replies = new Map()
  socket.onmessage = ({ data }) => { const { id, ...reply } = JSON.parse(data); replies.get(id)?.(reply); replies.delete(id) }
  let last = 0
  return {
    async evaluate(expression) {
      const { result } = await new Promise((done) => { const id = ++last; replies.set(id, done); socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })) })
      if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
      return result?.result?.value
    },
    close: () => socket.close(),
  }
}

/** Everything of ours that runs, by the folder of its program. */
const running = async () => (await listProcesses()).filter(({ path }) => path.startsWith(folder) || path.startsWith(paths.root))
const current = () => (existsSync(paths.currentFile) ? readJson(paths.currentFile) : {})
const netLog = (number) => join(windows ? tmpdir() : user.home, `trial-net-${number}.json`)

let starts = 0
async function open(language) {
  const number = ++starts
  const started = Date.now()
  const child = spawn(program, ['--inspect=127.0.0.1:0', ...mac ? ['-AppleLanguages', `(${language})`] : [`--lang=${language}`], `--log-net-log=${netLog(number)}`], { env, cwd: user?.home, stdio: ['ignore', 'ignore', 'pipe'], ...user && { uid: user.uid, gid: user.gid } })
  let output = ''
  child.stderr.on('data', (chunk) => { output += chunk; writeFileSync(join(results, `app-${number}.log`), hidden(output)) })
  const exited = new Promise((done) => child.once('exit', (code, signal) => done(signal ?? code)))
  const main = await debug(await waitFor('the main process', 60_000, () => { if (child.exitCode !== null) throw new Error(`the app ended with ${child.exitCode}: ${output.slice(-600)}`); return /ws:\/\/127\S+/.exec(output)?.[0] }))
  const inMain = (source) => main.evaluate(`(async (electron) => { ${source} })(process.getBuiltinModule('module').createRequire(${JSON.stringify(join(shell, 'src/main.mjs'))})('electron'))`)
  const inPage = (source) => inMain(`const [window] = electron.BrowserWindow.getAllWindows(); return window && await window.webContents.executeJavaScript(${JSON.stringify(source)}).catch(() => undefined)`)
  /** What the app's own page says: the one over the window at the first start, else the window's while it starts. */
  const said = () => inMain(`const [window] = electron.BrowserWindow.getAllWindows(); const cover = window?.contentView.children.find((view) => view.webContents && view.webContents !== window.webContents)
    const page = cover?.webContents ?? window?.webContents; if (!page?.getURL().startsWith('file:')) return ''
    return (await page.executeJavaScript('document.body.innerText').catch(() => '')).replace(/\\s+/g, ' ').trim()`)
  const app = {
    child, inMain, inPage, exited, started, output: () => output,
    /** Waits for Fishball's page, and notes what the window said until then. */
    async ready(timeout) {
      let before
      let last = 0
      await waitFor('Fishball is loaded', timeout, async () => {
        if (child.exitCode !== null) throw new Error(`the app ended with ${child.exitCode}: ${output.slice(-600)}`)
        const isReady = await inPage(`document.documentElement.hasAttribute('data-fishball-page') && !!document.querySelector('[data-fishball-nav=fishball]')`)
        const text = await said()
        const kind = text?.replace(/[\d.]+/g, '#')
        if (text && kind !== before) { before = kind; report.seen.push({ start: number, second: Math.round((Date.now() - started) / 1000), text }); console.log(`      ${Math.round((Date.now() - started) / 1000)} s: ${text}`); if (number === 1) { await sleep(700); picture(`first-start-${report.seen.length}`) } }
        if (text && Date.now() - last > 20_000) { last = Date.now(); console.log(`      ${Math.round((last - started) / 1000)} s: ${/\d+ \/ \d+ MB/.exec(text)?.[0] ?? text}`) }
        return isReady && !text
      })
      return Math.round((Date.now() - started) / 100) / 10
    },
    /** As the user quits. A process does not end while a debugger is connected, so we are gone by then. */
    async quit(how = 'electron.app.quit()') {
      await inMain(`setTimeout(() => { ${how} }, 500)`)
      main.close()
    },
    close: () => main.close(),
  }
  return app
}

let app
async function ended(code = 0) {
  assert.equal(await Promise.race([app.exited, sleep(40_000, 'timeout', { ref: false })]), code, 'the app quits normally')
  await waitFor('no process is left', 15_000, async () => (await running()).length === 0).catch(async () => assert.deepEqual((await running()).map(({ path }) => hidden(path)), []))
}

function install() {
  if (windows) execFileSync(installer, ['/S'], { stdio: 'ignore', timeout: 300_000 })
  else if (mac) execFileSync('/usr/bin/ditto', [installer, folder])
  // As a user does it, with all that it depends on.
  else execFileSync('apt-get', ['install', '-y', '--reinstall', installer], { stdio: 'pipe', env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' }, timeout: 300_000 })
  assert.ok(existsSync(program))
}
const UNINSTALL = `HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${APP_NAME}`

const GUIDE = (name, value) => `[data-fishball-guide-${name}${value === undefined ? '' : `="${value}"`}]`
const LOCAL = `fetch('/api/fishball-local-dsh').then((response) => response.json())`
let pairing
/** The clicks of a new user: a model, the local DSH, and a first task, which that DSH does. */
async function guide() {
  const see = (selector, timeout = 60_000) => waitFor(selector, timeout, () => app.inPage(`!!document.querySelector(${JSON.stringify(selector)})`))
  const click = async (selector) => {
    await waitFor(`click ${selector}`, 30_000, () => app.inPage(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node || node.disabled) return false; node.click(); return true })()`))
    await sleep(1000)
  }
  await see(GUIDE('phase', 'open'), 120_000)
  await sleep(1500)
  // Fishball's own external agents come first. Without them it goes on by API, beside the button that installs DSH-NTR or in its place.
  await click(`${GUIDE('side')}, ${GUIDE('next')}`)
  // That opens the form for a provider, and there is one already.
  await see(GUIDE('name', 'form'))
  await click(GUIDE('next'))
  // The menu names each provider above its models.
  await click(GUIDE('model'))
  await click('[role=menuitem]')
  // The guide goes on once the model has answered a test message. Task sessions follow it unless another one is chosen.
  await see(GUIDE('name', 'tasks')).catch(async (error) => { throw new Error(`${error.message}: ${await app.inPage(`document.querySelector('${GUIDE('says')}')?.innerText`)}`) })
  await click(GUIDE('next'))
  await see(GUIDE('name', 'install'))
  picture('guide-local-dsh')
  const started = Date.now()
  await click(GUIDE('local-act-install'))
  await see(GUIDE('name', 'ready'), 180_000).catch(async (error) => { throw new Error(`${error.message}: ${JSON.stringify(await app.inPage(LOCAL))}`) })
  const connected = Math.round((Date.now() - started) / 100) / 10
  await sleep(2500)
  picture('guide-connected')
  await click(GUIDE('next'))
  await see(GUIDE('say'))
  picture('guide-say')
  await app.inPage(`document.querySelector('${GUIDE('say')}').select()`)
  await app.inMain(`await electron.BrowserWindow.getAllWindows()[0].webContents.insertText('请在项目里写一个 hello.txt')`)
  await click(GUIDE('next'))
  await waitFor('the file', 120_000, () => existsSync(join(project, 'hello.txt'))).catch((error) => { throw new Error(`${error.message}: ${JSON.stringify(model.said)} ${JSON.stringify(model.results).slice(-1500)}`) })
  assert.equal(readFileSync(join(project, 'hello.txt'), 'utf8'), 'made by the local DSH')
  await waitFor('the task is submitted', 60_000, isReviewed)
  await sleep(1500)
  picture('guide-done')
  const { targetId } = await app.inPage(LOCAL)
  pairing = targetId
  return { connected, task: Math.round((Date.now() - started) / 1000) }
}
const isReviewed = () => app.inPage(`fetch('/api/fishball-taskboard/board').then((response) => response.json()).then(({ tasks }) => tasks.some(({ status }) => status === 'awaiting_review'))`)

/** The user's own DSH on this computer, which runs apart from the app: that of the local DSH, from an installed kernel, with a home of its own. */
const freePort = () => new Promise((done) => { const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => done(port)) }) })
const oldProgram = join(paths.root, 'trial-older')
const saved = { port: await freePort(), home: join(user?.home ?? tmpdir(), 'trial-dsh') }
async function ownDsh(kernel) {
  mkdirSync(saved.home, { recursive: true })
  if (user) execFileSync('chown', [`${user.uid}:${user.gid}`, saved.home])
  const child = spawn(program, [join(kernel, 'kernel/local-dsh.mjs'), '--no-open', '--host', '127.0.0.1', '--port', String(saved.port)], {
    cwd: saved.home, env: { ...env, DSH_HOME: saved.home, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], ...user && { uid: user.uid, gid: user.gid },
  })
  let said = ''
  child.stderr.on('data', (chunk) => { said = (said + chunk).slice(-2000) })
  let isUp = false
  const answers = new Map()
  child.on('message', (message) => { if (message.op === 'up') isUp = true; else answers.set(message.re, message) })
  await waitFor('the own DSH', 120_000, () => { if (child.exitCode !== null) throw new Error(`the own DSH ended: ${hidden(said)}`); return isUp })
  return {
    async token() {
      child.send({ op: 'pair', id: 1 })
      const { ok, value, message } = await waitFor('its token', 30_000, () => answers.get(1))
      assert.ok(ok, message)
      return value.value
    },
    async stop() { const gone = new Promise((done) => child.once('exit', done)); child.send('fishball-stop'); await gone },
  }
}
const targets = () => app.inPage(`fetch('/api/fishball/targets').then((response) => response.json()).then(({ targets }) => targets)`)
const post = (path, body) => app.inPage(`fetch(${JSON.stringify(path)}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then((response) => response.json())`)
const ownTarget = async () => (await targets())?.find(({ url }) => url.includes(`:${saved.port}/`))
const becomes = async (what, isIt) => waitFor(what, 90_000, async () => { const target = await ownTarget(); return target && isIt(target) && target })
  .catch(async (error) => { const { state, link } = await ownTarget() ?? {}; throw new Error(`${error.message}: ${JSON.stringify({ state, link })}`) })

const startedAt = Date.now()
let failed = false
report.speed = measure()
console.log(`      this computer: ${report.speed}`)
const minutes = Number(process.env.TRIAL_MINUTES)
if (minutes) setTimeout(async () => {
  const { name } = report.steps.at(-1)
  console.log(`TIME  the limit of ${minutes} minutes came during: ${name}. Nothing failed before it. ${report.speed}`)
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=Time limit, not a failure of the app::${minutes} minutes were not enough on this computer. It came during: ${name}`)
  if (existsSync(paths.updateLog)) console.log(hidden(readFileSync(paths.updateLog, 'utf8')).split('\n').slice(-10).join('\n'))
  report.steps.at(-1).seconds ??= 'at the limit'
  summarize('the time limit came first, which says nothing about the app')
  picture('time-limit')
  process.exit(3)
}, minutes * 60_000).unref()
try {
  await step('install', () => {
    const started = Date.now()
    install()
    const detail = { seconds: Math.round((Date.now() - started) / 1000), ...!mac && { megabytes: Math.round(statSync(installer).size / 1e6) } }
    if (mac) return detail
    if (!windows) return { ...detail, apparmor: existsSync(`/etc/apparmor.d/${APP_NAME}`), sandbox: (statSync(join(folder, 'chrome-sandbox')).mode & 0o7777).toString(8) }
    assert.ok(existsSync(join(process.env.APPDATA, `Microsoft/Windows/Start Menu/Programs/${PRODUCT_NAME}.lnk`)), 'in the start menu')
    const { DisplayName, DisplayVersion, Publisher } = JSON.parse(powershell(`Get-ItemProperty '${UNINSTALL}' | Select-Object DisplayName, DisplayVersion, Publisher | ConvertTo-Json`))
    return { ...detail, DisplayName, DisplayVersion, Publisher }
  })
  // The other machine at GitHub downloads the first kernel with Defender looking on. Here that takes the time that the update needs, so it looks on from the update.
  const unchecked = (verb) => powershell(`${verb}-MpPreference -ExclusionPath '${realpathSync(paths.root)}', '${paths.root}'`)
  if (windows && withUpdate) unchecked('Add')
  await step('the first start downloads a kernel and opens Fishball', async () => {
    app = await open('zh-CN')
    const seconds = await app.ready(900_000)
    await sleep(3_000)
    picture('fishball')
    assert.equal(current().current, first)
    assert.equal(await app.inPage(`fetch('/api/fishball-local-dsh').then((response) => response.status)`), 200)
    const longest = Math.max(...readdirSync(paths.runtimes, { recursive: true }).map((file) => join(paths.runtimes, file).length))
    const sandboxed = await app.inMain('return electron.app.getAppMetrics().filter(({ type }) => type === "Tab").every(({ sandboxed }) => sandboxed !== false)')
    return { seconds, longestPath: longest, sandboxed, title: await app.inMain('return electron.BrowserWindow.getAllWindows()[0].getTitle()') }
  })
  await step('a notification is shown', () => app.inMain(`if (!electron.Notification.isSupported()) return 'not supported here'
    const notification = new electron.Notification({ title: 'Trial', body: 'Synthetic' })
    return await Promise.race([new Promise((done, fail) => { notification.on('show', () => done('shown')); notification.on('failed', (_event, error) => ${windows ? 'fail(new Error(error))' : `done('not shown: ' + error)`}); notification.show() }), new Promise((done) => setTimeout(done, 10000, 'no answer from the system'))])`))
  if (windows && withUpdate) unchecked('Remove')
  if (withUpdate) await step('the user connects a DSH of their own at http://localhost', async () => {
    const dsh = await ownDsh(join(paths.runtimes, older))
    // The update removes the older kernel, and this DSH goes on with it. On Windows a copy would take too long.
    if (!windows) execFileSync('cp', ['-al', join(paths.runtimes, older), oldProgram])
    const { ok, code } = await post('/api/fishball/targets/add', { url: `http://localhost:${saved.port}/api/agent/mcp` })
    assert.ok(ok, code)
    const { targetId, endpointEpoch } = await ownTarget()
    const ref = `FISHBALL_TARGET_TOKEN_${targetId}__${endpointEpoch}`.replaceAll('-', '_')
    const answer = await post('/api/credentials/set', { type: 'client-request', rpcId: '1', method: 'credentials/set', payload: { args: { ref, value: await dsh.token() } } })
    assert.ok(answer.result?.ok, 'its token is saved')
    await becomes('it is connected', ({ state }) => state === 'connected')
    await dsh.stop()
  })
  if (withUpdate) await step('a newer kernel is found, checked and used after a restart', async () => {
    Object.assign(registry, { latest: kernels.at(-1), latestCore: cores.at(-1) })
    await app.inMain(`globalThis.dialogs = []; electron.dialog.showMessageBox = async (...args) => { dialogs.push(args.at(-1)); return { response: args.at(-1).cancelId ?? 0 } }
      const items = (menu) => menu.items.flatMap((item) => [item, ...item.submenu ? items(item.submenu) : []]); items(electron.Menu.getApplicationMenu()).find(({ label }) => /Check for Updates|检查更新/.test(label)).click()`)
    const started = Date.now()
    let told = 0
    await waitFor('the update is ready', 900_000, () => {
      const passed = Math.floor((Date.now() - started) / 60_000)
      if (passed > told) { told = passed; console.log(`      ${passed} min: updating, ${readdirSync(paths.root).length} folders and files, kernels: ${readdirSync(paths.runtimes).join(', ')}`) }
      return current().current === newest
    })
    const seconds = Math.round((Date.now() - started) / 1000)
    const [dialog] = await app.inMain('return dialogs')
    if (existsSync(paths.updateLog)) console.log(hidden(readFileSync(paths.updateLog, 'utf8')).trim().split('\n').slice(-8).map((line) => `      ${line}`).join('\n'))
    // What the button of the notice does. The new process has another number, and its page is looked at in the next step.
    await app.quit('electron.app.relaunch(); electron.app.quit()')
    await Promise.race([app.exited, sleep(40_000, undefined, { ref: false })])
    await waitFor('the new kernel is ready', 240_000, () => current().ready === true && current().current === newest)
    return { seconds, dialog }
  })
  const guided = ['the guide installs a local DSH, which does a task', guide]
  if (!withUpdate) await step(...guided)
  /** Asks the app that runs to quit, as another process of the user. */
  const askToQuit = async () => {
    spawn(program, ['--quit'], { env, stdio: 'ignore', ...user && { uid: user.uid, gid: user.gid } })
    await waitFor('the app has quit', 40_000, async () => (await running()).length === 0)
  }
  // The update takes most of the time that a machine at GitHub has, and the other one tries this.
  if (windows && withUpdate) await step('the updated app quits when it is asked to', askToQuit)
  else if (mac) await step('quit, with a local DSH that runs', async () => { await app.quit(); await ended() })
  else await step('the installer again, while the app runs', async () => {
    // On Windows a process does not end while we are connected to it.
    if (windows) app.close()
    assert.ok((await running()).length > 0, 'the app runs')
    install()
    // On Windows it asks the app to quit first. On Linux the old program goes on until the user quits it.
    if (windows) assert.deepEqual((await running()).map(({ path }) => hidden(path)), [], 'the app was ended')
    else if (!withUpdate) { await app.quit(); await ended() } else await askToQuit()
  })
  await step(`it starts with the kernel that is there${outside ? '' : ', without a network'}`, async () => {
    registry.close()
    app = await open('en-US')
    const seconds = await app.ready(240_000)
    assert.equal(current().current, newest)
    assert.ok(!report.seen.some(({ start, text }) => start === starts && /Download/.test(text)), 'nothing is downloaded')
    await sleep(3_000)
    picture('second-start')
    return { seconds }
  })
  if (withUpdate) await step('the DSH at http://localhost needs its connector updated, and then connects with the token it had', async () => {
    const { targetId } = await ownTarget()
    let link
    if (!windows) {
      const outdated = await ownDsh(oldProgram)
      await post('/api/fishball/targets/retry', { targetId });
      ({ link } = await becomes('Fishball says why it does not connect', ({ link }) => link?.code === 'TARGET_UNPROVEN'))
      await outdated.stop()
    }
    const dsh = await ownDsh(join(paths.runtimes, newest))
    await post('/api/fishball/targets/retry', { targetId })
    await becomes('it is connected again', ({ state }) => state === 'connected')
    await dsh.stop()
    // The task in the guide is for the local DSH.
    assert.ok((await post('/api/fishball/targets/remove', { targetId, confirmed: true })).ok)
    return { before: link?.code ?? 'not tried here' }
  })
  // The other machine at GitHub tries the guide, as here the time would not be enough.
  if (withUpdate && !windows) await step(...guided)
  if (!withUpdate) await step('the local DSH started with it, with the same pairing', async () => {
    const { targetId } = await waitFor('the local DSH runs', 120_000, async () => { const now = await app.inPage(LOCAL); return now.state === 'running' && now })
    assert.equal(targetId, pairing)
    assert.ok(await isReviewed())
  })
  if (!withUpdate) await step("a coding agent of the user's is found, and has the user's own home, where its sign-in is", async () => {
    const { engines } = await app.inPage(`fetch('/api/fishball/engines').then((response) => response.json())`)
    const found = engines.find(({ engine }) => engine === 'codex')
    const seen = existsSync(agent.told) ? readFileSync(agent.told, 'utf8').trim() : undefined
    if (!windows) assert.deepEqual([found.version, seen], [AGENT_VERSION, user.home], JSON.stringify(found))
    return { ...found, home: seen === undefined ? 'not asked' : hidden(seen) }
  })
  await step('quit', async () => { await app.quit(); await ended() })
  await step('it talks to nobody else', () => {
    const hosts = new Set(globSync('trial-net-*.json', { cwd: windows ? tmpdir() : user.home }).flatMap((name) => [...readFileSync(join(windows ? tmpdir() : user.home, name), 'utf8').matchAll(/"(?:\d+\/\d+\/)?https?:\/\/([^/" ]+)/g)].map((match) => match[1].replace(/:\d+$/, ''))))
    assert.deepEqual([...hosts].filter((host) => host !== '127.0.0.1'), [])
  })
  if (!mac) await step('uninstall', async () => {
    if (windows) execFileSync(join(folder, 'Uninstall.exe'), ['/S'], { stdio: 'ignore' })
    else execFileSync('apt-get', ['purge', '-y', APP_NAME], { stdio: 'pipe' })
    // On Windows it goes on in a copy of itself.
    await waitFor('the program is gone', 180_000, () => !existsSync(folder))
    assert.ok(existsSync(join(paths.dshHome, 'profiles')), 'the user keeps their data')
    if (!windows) { assert.ok(!existsSync(`/etc/apparmor.d/${APP_NAME}`)); return {} }
    await waitFor('the registry is clean', 20_000, () => powershell(`Test-Path '${UNINSTALL}'`) === 'False')
    assert.ok(!existsSync(paths.runtimes) && !existsSync(paths.downloads), 'the kernels are gone')
    return { kept: readdirSync(paths.root) }
  })
  if (windows) await step('nothing was blocked', () => {
    const since = new Date(startedAt).toISOString()
    const events = (log, ids) => `@(Get-WinEvent -FilterHashtable @{ LogName = '${log}'; Id = ${ids}; StartTime = [datetime]::Parse('${since}') } -ErrorAction SilentlyContinue | Where-Object { $_.Message -like '*${APP_NAME}*' }).Count`
    const found = JSON.parse(powershell(`[pscustomobject]@{ codeIntegrity = ${events('Microsoft-Windows-CodeIntegrity/Operational', '3033,3076,3077')}
      defender = ${events('Microsoft-Windows-Windows Defender/Operational', '1006,1015,1116,1117')} } | ConvertTo-Json`))
    assert.deepEqual(found, { codeIntegrity: 0, defender: 0 })
    // Without it this says nothing about Defender.
    return { defenderIsOn: powershell('(Get-MpComputerStatus).RealTimeProtectionEnabled') === 'True' }
  })
} catch (error) {
  failed = true
  console.log(hidden(error.stack))
  summarize('a step failed')
  picture('failed')
  for (const file of [paths.hostLog, paths.updateLog]) if (existsSync(file)) console.log(`${hidden(file)}:\n${hidden(readFileSync(file, 'utf8')).split('\n').slice(-30).join('\n')}`)
  for (const { pid } of await running()) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
} finally {
  registry.close()
  model.close()
  for (const name of globSync('trial-net-*.json', { cwd: windows ? tmpdir() : user.home })) rmSync(join(windows ? tmpdir() : user.home, name), { force: true })
}
if (!failed) summarize('passed')
process.exit(failed ? 1 : 0)
