/**
 * The whole way in the real app, for a new user: the first start downloads the kernel, the guide installs the local DSH with one click,
 * and a task that is asked for in the guide is done by it. Then the app quits, starts again on a newer kernel, and it all still runs.
 * For Linux (with a display, `xvfb-run -a`) and Windows. Needs `npm run package:kernel`.
 *
 *   node test/local-dsh/guide.mjs <unpacked Electron> <folder for pictures>
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import semver from 'semver'
import { APP_NAME, appPaths, PRODUCT_NAME } from '../../apps/desktop/src/paths.mjs'
import { temporaryHome } from '../../apps/desktop/src/platform.mjs'
import { listProcesses, treeOf } from '../../apps/desktop/src/processes.mjs'
import { nextRuntime, readJson } from '../../apps/desktop/src/runtimes.mjs'
import { pairId } from '../../apps/desktop/src/versions.mjs'
import { track } from '../../scripts/lib/cleanup.mjs'
import { ROOT } from '../../scripts/lib/dsh.mjs'
import { kernelRegistry, nextKernel, packedPair, pinnedCore, pinnedKernel } from '../../scripts/lib/kernel-registry.mjs'
import { logIn, makeHome, modelRows, until, workingModel } from './harness.mjs'

const [electron, pictures] = process.argv.slice(2).map((path) => resolve(path))
if (!pictures) { console.error('usage: guide.mjs <unpacked Electron> <folder for pictures>'); process.exit(2) }
mkdirSync(pictures, { recursive: true })
const windows = process.platform === 'win32'
const log = (message) => console.log(`ok   ${message}`)
const NEXT = semver.inc(pinnedKernel(), 'patch')
const NEXT_ID = pairId(pinnedCore(), NEXT)

const temp = mkdtempSync(join(tmpdir(), 'fishball-walk-'))
const project = join(temp, 'project')
mkdirSync(project)
const env = { ...temporaryHome(join(temp, 'home')), TMPDIR: tmpdir(), DSH_AGENTS_HOME: join(temp, 'home/agents'), ...Object.fromEntries(['DISPLAY', 'XAUTHORITY'].filter((name) => process.env[name]).map((name) => [name, process.env[name]])) }
for (const folder of [env.HOME, env.APPDATA, env.LOCALAPPDATA]) if (folder) mkdirSync(folder, { recursive: true })
const paths = appPaths(env)
// The name with a space, for the folder and the program, as on the Mac.
const bundle = join(temp, PRODUCT_NAME)
const app = join(bundle, 'resources/app')
const program = join(bundle, windows ? `${APP_NAME}.exe` : PRODUCT_NAME)

/** The shell without a kernel, as in test/platform/kernel-trial.mjs. */
function assemble() {
  cpSync(electron, bundle, { recursive: true, verbatimSymlinks: true })
  renameSync(join(bundle, windows ? 'electron.exe' : 'electron'), program)
  for (const folder of ['src', 'lib', 'bin', 'bin-windows']) if (existsSync(join(ROOT, 'apps/desktop', folder))) cpSync(join(ROOT, 'apps/desktop', folder), join(app, folder), { recursive: true })
  const { name, productName, desktopName, version, type, main } = readJson(join(ROOT, 'apps/desktop/package.json'))
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name, productName, desktopName, version, type, main, build: 'trial' }))
  cpSync(join(ROOT, 'node_modules/semver'), join(app, 'node_modules/semver'), { recursive: true })
}

async function debug(url) {
  const socket = new WebSocket(url)
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error('no debugging connection')) })
  const replies = new Map()
  socket.onmessage = ({ data }) => { const { id, ...reply } = JSON.parse(data); replies.get(id)?.(reply); replies.delete(id) }
  let last = 0
  const send = (method, params = {}) => new Promise((done) => { const id = ++last; replies.set(id, done); socket.send(JSON.stringify({ id, method, params })) })
  return {
    send, close: () => socket.close(),
    async evaluate(expression) {
      const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
      return result?.result?.value
    },
  }
}

async function open(registry) {
  const child = spawn(program, ['--remote-debugging-port=0', '--inspect=127.0.0.1:0', '--disable-gpu', '--lang=zh-CN', ...(!windows && process.getuid() === 0 ? ['--no-sandbox'] : [])], { env: { ...env, FISHBALL_REGISTRY: registry }, stdio: ['ignore', 'ignore', 'pipe'] })
  track(child.pid)
  let output = ''
  child.stderr.on('data', (chunk) => { output += chunk })
  const exited = new Promise((done) => child.once('exit', done))
  const portFile = join(paths.userData, 'DevToolsActivePort')
  rmSync(portFile, { force: true })
  const target = await until(async () => {
    if (child.exitCode !== null) throw new Error(`the app ended: ${output}`)
    if (!existsSync(portFile)) return undefined
    const targets = await fetch(`http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}/json/list`).then((answer) => answer.json(), () => [])
    return targets.find(({ type, url }) => type === 'page' && url.startsWith('http://127.0.0.1:'))
  }, () => `the page\n${output.slice(-2000)}`, 300_000)
  const page = await debug(target.webSocketDebuggerUrl)
  const get = (path) => page.evaluate(`fetch(${JSON.stringify(path)}).then((answer) => answer.json())`)
  const w = {
    page, get,
    async picture(name) { writeFileSync(join(pictures, `${name}.png`), Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')) },
    see: (selector, ms) => until(() => page.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`), selector, ms),
    /** A real click on it. */
    async click(selector) {
      const at = await until(() => page.evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node || node.disabled) return; node.scrollIntoView({ block: 'nearest' }); const { x, y, width, height } = node.getBoundingClientRect(); const at = { x: x + width / 2, y: y + height / 2 }; return node.contains(document.elementFromPoint(at.x, at.y)) ? at : undefined })()`), `click ${selector}`)
      for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 })
    },
    async quit() {
      const tree = treeOf(await listProcesses(), child.pid)
      page.close()
      const main = await debug(/ws:\/\/127\S+/.exec(output)[0])
      await main.evaluate(`setTimeout(() => process.getBuiltinModule('module').createRequire(${JSON.stringify(join(app, 'src/main.mjs'))})('electron').app.quit(), 500); 1`)
      main.close()
      await Promise.race([exited, sleep(30_000)])
      const now = await listProcesses()
      assert.deepEqual(tree.filter((one) => now.some(({ pid, started }) => pid === one.pid && started === one.started)).map(({ path }) => path), [], 'nothing is left running')
      return tree.length
    },
  }
  return w
}
const GUIDE = (name, value) => `[data-fishball-guide-${name}${value === undefined ? '' : `="${value}"`}]`
/** "Or by API" on the first page: beside the button that installs DSH-NTR, or the main one where there is nothing to install. */
const BY_API = `${GUIDE('side')}, ${GUIDE('next')}`

const model = await workingModel({ folder: project })
/** The provider is there already; choosing the model is part of the guide. */
const rows = makeHome({ rows: [modelRows(model.url)[0]], dshHome: paths.dshHome })
const registry = await kernelRegistry(packedPair())
let failed = false
let w
try {
  assemble()
  let began = Date.now()
  w = await open(registry.url)
  await w.see(GUIDE('phase', 'open'), 120_000)
  log(`first start to the guide: ${Math.round((Date.now() - began) / 1000)} s`)
  await sleep(1500)
  await w.picture('1-agents')
  await w.click(BY_API)
  // That opens the form for a provider, and there is one already.
  await w.see(GUIDE('name', 'form'))
  await w.click(GUIDE('next'))
  await w.click(GUIDE('model'))
  await w.click('[role=menuitem]')
  // The model has answered the test message. Task sessions follow it unless another one is chosen.
  await w.see(GUIDE('name', 'tasks'))
  await w.click(GUIDE('next'))
  await w.see(GUIDE('name', 'install'))
  await sleep(600)
  await w.picture('2-local-dsh')
  began = Date.now()
  await w.click(GUIDE('local-act-install'))
  await w.see(GUIDE('name', 'working'), 5000)
  await w.picture('3-installing')
  await w.see(GUIDE('name', 'ready'))
  const seconds = (Date.now() - began) / 1000
  await sleep(500)
  await w.picture('4-connected')
  log(`one click, and it is connected after ${seconds.toFixed(1)} s`)
  await sleep(2500)
  assert.equal((await w.get('/api/fishball-local-dsh')).model, 'ok')
  await w.click(GUIDE('next'))
  await w.click(GUIDE('say'))
  await w.page.evaluate(`document.querySelector('${GUIDE('say')}').select()`)
  await w.page.send('Input.insertText', { text: '请在项目里写一个 hello.txt' })
  await w.picture('5-say')
  await w.click(GUIDE('next'))
  await until(() => existsSync(join(project, 'hello.txt')), () => `the file: ${JSON.stringify(model.said)} ${JSON.stringify(model.results).slice(-1500)}`, 90_000)
  assert.equal(readFileSync(join(project, 'hello.txt'), 'utf8'), 'made by the local DSH')
  const isReviewed = async () => (await w.get('/api/fishball-taskboard/board')).tasks.some(({ status }) => status === 'awaiting_review')
  await until(isReviewed, 'the task is submitted')
  await sleep(1500)
  await w.picture('6-done')
  log('the task that was asked for in the guide is done and waits for the user')
  const { targetId } = await w.get('/api/fishball-local-dsh')
  /** Its own page, opened as the button does it. */
  const itsPage = async () => logIn((await w.page.evaluate(`fetch('/api/fishball-local-dsh/open', { method: 'POST' }).then((answer) => answer.json())`)).url)
  const NAME = ['providers', 'mine', 'displayName']
  await (await itsPage()).rpc('settings/mutate', { ns: 'llm-pi-ai', ops: [{ op: 'set', path: NAME, value: 'Its own' }] })
  log(`the app quits and leaves nothing of ${await w.quit()} processes`)

  registry.kernels[NEXT] = nextKernel(NEXT)
  registry.latest = NEXT
  w = await open(registry.url)
  // It looks for a new kernel by itself, and uses it at the next start.
  await until(() => nextRuntime(paths) === NEXT_ID, 'the new kernel is there', 240_000)
  await until(async () => (await w.get('/api/fishball-local-dsh')).state === 'running', 'it started with Fishball')
  await w.quit()
  w = await open(registry.url)
  const status = await until(async () => { const now = await w.get('/api/fishball-local-dsh'); return now.state === 'running' && now }, 'it runs on the new kernel')
  assert.equal(status.targetId, targetId)
  assert.ok((await listProcesses()).some(({ command = '', path = '' }) => `${command} ${path}`.includes(NEXT_ID)) || readJson(paths.currentFile).current === NEXT_ID)
  assert.ok(await isReviewed())
  const { namespaces } = await (await itsPage()).rpc('settings/describe')
  assert.equal(namespaces.find(({ ns }) => ns === 'llm-pi-ai').value.providers.mine.displayName, 'Its own')
  log('after an update of the kernel it starts with Fishball again, with the same pairing and its own models')
  await w.quit()
} catch (error) {
  failed = true
  console.error(error)
  await w?.picture('failed').catch(() => {})
  if (existsSync(paths.hostLog)) console.error(readFileSync(paths.hostLog, 'utf8').slice(-3000))
}
registry.close()
model.close()
rows.remove()
process.exitCode = failed ? 1 : 0
if (!failed) rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
process.exit()
