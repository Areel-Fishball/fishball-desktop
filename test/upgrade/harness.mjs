/** What the upgrade tests share: homes with something to lose, and ways to look at and work the app from outside. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { FIXTURE_HOME } from '@fishball-desktop/contract/fixtures'
import { appPaths } from '../../apps/desktop/src/paths.mjs'
import { detachedFrom, listProcesses, ownFolders, treeOf } from '../../apps/desktop/src/processes.mjs'
import { board, createProject, startApp, waitFor } from '../../packages/fishball-notifications/test/real-app.mjs'
import { appOn, endTree } from '../../scripts/lib/cleanup.mjs'
import { ROOT } from '../../scripts/lib/dsh.mjs'

export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
export const STAGE_TIMEOUT_MS = 600_000
/** Nothing but what macOS itself has there. */
const PATH = '/usr/bin:/bin'
const PLUGIN = 'synthetic-user-plugin'
/** A plugin of the user. It reports which versions run, from inside the host. */
const PLUGIN_CODE = `
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'
export const inject = ['tools']
export const apply = (ctx) => {
  const report = () => {
    const rows = [...ctx.loader.entries()].filter((entry) => !entry.options.group && entry.fiber?.state === 2 && !entry.disabled)
    const core = rows.find((entry) => entry.options.id === 'fishball-core')
    writeFileSync(process.env.DSH_HOME + '/report.json', JSON.stringify({
      pid: process.pid, kernel: JSON.parse(readFileSync(new URL('../package.json', pathToFileURL(process.argv[1])), 'utf8')).version, dsh: getDshRuntimeVersion(), core: core && ctx.get('pluginPackages').packageOf(core.options.name, core.parent.tree.ctx.baseUrl).version,
      names: rows.map((entry) => entry.options.name), tools: [...ctx.tools.names().known],
    }))
  }
  const timer = setInterval(report, 300)
  ctx.effect(() => () => clearInterval(timer))
}
`
const USER_PATCH = '# a synthetic setting of the user\n- { id: ui-theme-synthetic-marker, disabled: true }\n'

/** A home of someone who already uses the app: agent sessions, and a plugin of their own. */
function newHome() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-upgrade-')))
  cpSync(FIXTURE_HOME, home, { recursive: true })
  const paths = appPaths({ HOME: home })
  const profile = join(paths.dshHome, 'profiles/fishball')
  const plugin = join(profile, 'node_modules', PLUGIN)
  mkdirSync(plugin, { recursive: true })
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({ name: PLUGIN, version: '1.0.0', type: 'module', exports: './index.js', peerDependencies: { '@deepseek-ai/dsh-app-boot': '*' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(plugin, 'cordis.patch.yml'), `- insert:\n    - { id: ${PLUGIN}, name: ${PLUGIN} }\n`)
  writeFileSync(join(plugin, 'index.js'), PLUGIN_CODE)
  const { bundles } = readJson(join(ROOT, 'kernel/profile.json')).dsh.profile
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'dsh-profile-fishball', private: true, dependencies: { [PLUGIN]: '1.0.0' }, dsh: { profile: { bundles: [...bundles.slice(0, 2), PLUGIN] } } }))
  return home
}

/** What runs, as the user's own plugin sees it in a host that started after `since`. */
export async function running(home, since) {
  const file = join(appPaths({ HOME: home }).dshHome, 'report.json')
  return waitFor('a report from the host', () => {
    try { const text = readFileSync(file, 'utf8'); const report = JSON.parse(text); return report.core && fresh(file, since) ? report : undefined } catch { return undefined }
  }, 60_000)
}
const fresh = (file, since) => statSync(file).mtimeMs >= since

const commandOf = async (pid) => { try { return execFileSync('/bin/ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }) } catch { return '' } }

/** Everything the app starts, by the path of its program. */
export function watchProcesses(pid, home) {
  const seen = new Map()
  const keys = new Map()
  const since = Math.floor(Date.now() / 1000) * 1000
  let stop = false
  const done = (async () => {
    while (!stop) {
      const processes = await listProcesses()
      const tree = [...treeOf(processes, pid), ...detachedFrom(processes, ownFolders(appPaths({ HOME: home }).runtimes), since)]
      for (const item of tree) {
        const key = `${item.pid} ${item.started}`
        const before = seen.get(key)
        if (before?.path === item.path || item.path === '<defunct>') continue
        // DSH itself runs git for its list of changed files, if this Mac has it.
        const inHost = before?.inHost || seen.get(keys.get(item.ppid))?.inHost || await commandOf(item.pid).then((command) => command.includes('/kernel/host.mjs'))
        seen.set(key, { ...item, inHost, paths: [...before?.paths ?? [], item.path] })
        keys.set(item.pid, key)
      }
      await sleep(250)
    }
  })()
  // Reported by whoever waits for it. Until then it must not end the test behind the steps' back.
  done.catch(() => {})
  return {
    async cancel() { stop = true; await done },
    async end() {
      await this.cancel()
      const programs = (all) => [...new Set(all.flatMap((item) => item.paths))].filter((path) => !/^\(.+\)$/.test(path)) // it is ending
      const items = [...seen.values()]
      // A program found by PATH, which has only macOS's folders here, can have a bare name.
      const tools = /^(\/(bin|usr\/bin|usr\/sbin|sbin)\/)?[\w-]+$/
      const isOwn = (path) => /\/Fishball Desktop\.app\/Contents\//.test(path) || path.startsWith(home)
      const git = /(^|\/)(git|xcode-select|xcrun|xcodebuild|git-core\/[\w-]+)$/
      assert.deepEqual(programs(items).filter((path) => !isOwn(path) && !tools.test(path) && !git.test(path)), [], 'only the app itself and tools of macOS')
      assert.deepEqual(programs(items.filter((item) => !item.inHost)).filter((path) => git.test(path)), [], 'the app and its installer use no git')
      assert.deepEqual(programs(items).filter((path) => !isOwn(path) && /(^|\/)(node|npm|npx|pnpm|make|clang|cc|python3?)$/i.test(path)), [], 'no host tool')
      assert.deepEqual(programs(items).filter((path) => /cua/i.test(path)), [], 'no computer use')
      return seen
    },
    async left() {
      const processes = await listProcesses()
      return [...seen.values()].filter((item) => processes.some((now) => now.pid === item.pid && now.started === item.started)).map((item) => item.path)
    },
  }
}

async function open(home, registry, options = {}) {
  const since = Date.now()
  let processes
  const app = await startApp({ home, env: { PATH, FISHBALL_REGISTRY: registry?.url ?? 'http://127.0.0.1:9' }, patch: USER_PATCH, kernel: false, ...options })
  try {
    processes = watchProcesses(app.child.pid, home)
    // The first start of a home downloads its kernel, and then there is a page.
    await waitFor('a kernel is there', () => existsSync(app.paths.currentFile) || app.child.exitCode !== null, STAGE_TIMEOUT_MS)
    await (await app.connect()).ready()
    const seconds = (Date.now() - since) / 1000
    // Dialogs would wait for someone to click.
    await app.inMain(`globalThis.dialogs = []; electron.dialog.showMessageBox = async (...args) => { dialogs.push(args.at(-1)); return { response: args.at(-1).cancelId ?? 0 } }`)
    return Object.assign(app, {
      since,
      seconds,
      processes,
      paths: appPaths({ HOME: home }),
      /** The text of the notice. */
      notice: () => app.inMain(`const page = electron.webContents.getAllWebContents().find((item) => item.getURL().startsWith('data:')); return page && !page.isLoading() ? page.executeJavaScript('document.body.innerText') : undefined`),
      clickNotice: (selector) => app.inMain(`electron.webContents.getAllWebContents().find((item) => item.getURL().startsWith('data:')).executeJavaScript(${JSON.stringify(`document.querySelector('${selector}').click()`)})`),
      /** Clicks the menu item and returns the dialog. */
      async checkForUpdates() {
        const before = await app.inMain('return dialogs.length')
        await app.inMain(`electron.Menu.getApplicationMenu().items[0].submenu.items.find((item) => /Check for Updates|检查更新/.test(item.label)).click()`)
        await waitFor('the dialog', async () => await app.inMain('return dialogs.length') > before, 60_000)
        return app.inMain('return dialogs.at(-1)')
      },
      async quit() {
        const started = Date.now()
        await app.stop({ keep: true })
        const seen = await processes.end()
        await waitFor('no process is left', async () => (await processes.left()).length === 0, 15_000)
        return { seconds: (Date.now() - started) / 1000, seen }
      },
    })
  } catch (error) {
    console.error(app.log().slice(-3000), app.hostLog().slice(-3000))
    await app.stop({ keep: true })
    await processes?.cancel()
    throw error
  }
}

/**
 * Runs the steps of a test on one home, with a function that starts the app there. At the end nothing of it is left, also
 * when a step failed or the runner gave up the test while its steps went on.
 */
export async function chain(t, steps) {
  const home = newHome()
  let app
  let starting
  let ended = false
  t.after(async () => {
    ended = true
    await starting?.catch(() => {})
    if (app) await app.stop({ keep: true })
    const again = appOn(home) // it has started itself again
    if (again) await endTree(again)
    await app?.processes.cancel().catch(() => {})
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const start = (registry, options) => {
    if (ended) throw new Error('the test is over')
    if (registry) registry.asked = 0
    starting = open(home, registry, options)
    return starting.then((started) => (app = started))
  }
  try { await steps(home, start) } catch (error) {
    console.error(t.name, error)
    const log = app && join(app.paths.logs, 'update.log')
    if (log && existsSync(log)) console.error(`update log:\n${readFileSync(log, 'utf8').slice(-3000)}`)
    if (app) console.error(`app log:\n${app.log().slice(-2000)}\nhost log:\n${app.hostLog().slice(-2000)}`)
    throw error
  }
}

/** Something to lose: a conversation and a project. */
export async function work(app, name) {
  const { result } = await app.say(createProject(name))
  assert.equal(JSON.parse(await result()).project.name, name)
  await waitFor('a reply', () => app.inPage(`return document.body.innerText.includes('Synthetic reply.')`))
}
/** The same conversation still knows the project, and our plugins and the user's still run without computer use. */
export async function expectIntact(home, app, projects, report) {
  await waitFor('the old conversation', () => app.inPage(`return document.body.innerText.includes('Synthetic message')`))
  // Not with a tool: which ones a session has changes with the version of Fishball.
  const names = (await board(app))?.projects.map(({ name }) => name) ?? []
  assert.deepEqual(projects.filter((name) => !names.includes(name)), [], 'the projects are kept')
  if (app.say) {
    const before = app.model.requests.length
    await app.say()
    await waitFor('the model is asked in the old conversation', () => app.model.requests.slice(before).some((text) => text.includes('Synthetic message')))
  }
  for (const name of ['fishball-generic', 'fishball-local-agents', 'fishball-notifications', PLUGIN]) assert.ok(report.names.includes(name), `${name} runs`)
  assert.deepEqual([...report.names, ...report.tools].filter((name) => /(^|[/_-])(cua|computer-use)([/_-]|$)/i.test(name) && !name.endsWith('computer-use-off.mjs')), [], 'computer use is off')
  assert.equal(await app.inPage(`return (await fetch('/api/local-agents/sessions').then((response) => response.json())).sessions.length > 0`), true, 'Local Agents')
  assert.match(readFileSync(join(appPaths({ HOME: home }).dshHome, 'profiles/fishball/cordis.patch.yml'), 'utf8'), /a synthetic setting of the user/)
}

/** The page of an app that started itself again, and its process. */
export async function attach(home) {
  const { userData } = appPaths({ HOME: home })
  const portFile = join(userData, 'DevToolsActivePort')
  const target = await waitFor('the page of the new start', async () => {
    if (!existsSync(portFile)) return undefined
    const targets = await fetch(`http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}/json/list`).then((response) => response.json(), () => [])
    return targets.find((item) => item.type === 'page' && item.url.startsWith('http://127.0.0.1:'))
  }, 120_000)
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail })
  let last = 0
  const pid = Number(readlinkSync(join(userData, 'SingletonLock')).split('-').at(-1))
  return {
    pid,
    inPage: (source) => new Promise((done) => {
      const id = ++last
      const listen = ({ data }) => { const reply = JSON.parse(data); if (reply.id === id) { socket.removeEventListener('message', listen); done(reply.result?.result?.value) } }
      socket.addEventListener('message', listen)
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: `(async () => { ${source} })()`, awaitPromise: true, returnByValue: true } }))
    }),
    async quit() {
      socket.close()
      execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).terminate`])
      await waitFor('the app has quit', async () => !(await listProcesses()).some((item) => item.pid === pid), 30_000)
    },
  }
}
