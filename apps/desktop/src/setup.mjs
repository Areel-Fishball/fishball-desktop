/**
 * The first start: there is no kernel on this computer yet, so the window shows how the newest one is being downloaded. The app
 * itself draws this page, as Fishball is not there. Also used when the user wants the kernel downloaded again.
 */
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { askPage } from './navigation.mjs'
import { appPage } from './test-builds.mjs'
import { setWantsTest, wantsTest } from './test-version.mjs'
import { nameOf } from './versions.mjs'
import { startWorker } from './worker.mjs'

const ACTION = 'fishball-setup:'
/** How soon a download goes on by itself after the network is back. */
const ONLINE_MS = 3_000

const gigabytes = (bytes) => (bytes / 1e9).toFixed(1)
const megabytes = (bytes) => Math.round(bytes / 1e6)

const TEXTS = {
  en: {
    preparing: ['Downloading Fishball', () => 'Looking for the newest version…'],
    downloading: ['Downloading Fishball', ({ done, total }) => `${megabytes(done)} of ${megabytes(total)} MB`],
    checking: ['Installing and checking', ({ version }) => `Fishball ${nameOf(version)}`],
    offline: ['Connection lost', () => 'The first start needs the internet. It goes on by itself once you are connected.'],
    error: ['Download paused', ({ test }) => `${test ? 'GitHub' : 'npm'} cannot be reached right now.`],
    space: ['Not enough disk space left', ({ needed, free }) => (needed ? `It needs ${gigabytes(needed)} GB, and only ${gigabytes(free)} GB is free.` : 'Free some space and try again.')],
    folder: ['The folder for its data cannot be used', ({ folder }) => `Fishball cannot write to ${folder}. Check its permissions and try again.`],
    unfit: ['Problem with this version', ({ version }) => `Fishball ${nameOf(version)} did not pass its checks.`],
    none: ['No test version', () => ''],
    unread: ['Release too old', () => 'The data here is from a newer version.'],
    shell: ['This app is too old', () => 'The newest Fishball needs a newer version of this app.'],
    done: ['Download complete', () => ''],
    quit: 'Quit', retry: 'Try Again', log: 'Show Log', keep: 'Keep the Current One', release: 'Return to the Release', app: 'Open Download Page',
  },
  zh: {
    preparing: ['正在下载 Fishball', () => '正在查找最新版本…'],
    downloading: ['正在下载 Fishball', ({ done, total }) => `${megabytes(done)} / ${megabytes(total)} MB`],
    checking: ['正在安装和检查', ({ version }) => `Fishball ${nameOf(version, true)}`],
    offline: ['网络中断', () => '第一次打开要联网下载，连上后会自动继续'],
    error: ['下载暂停', ({ test }) => `暂时无法连接 ${test ? 'GitHub' : 'npm'}`],
    space: ['磁盘剩余空间不足', ({ needed, free }) => (needed ? `需要 ${gigabytes(needed)} GB，现在只剩 ${gigabytes(free)} GB` : '请腾出一些空间再试')],
    folder: ['数据文件夹用不了', ({ folder }) => `没法写入 ${folder}，请检查它的权限再试`],
    unfit: ['当前版本错误', ({ version }) => `Fishball ${nameOf(version, true)} 没通过检查`],
    none: ['暂无测试版', () => ''],
    unread: ['正式版过旧', () => '现有数据来自更新的版本'],
    shell: ['需要更新 app', () => '最新的 Fishball 需要新版的 app'],
    done: ['下载好了', () => ''],
    quit: '退出', retry: '重试', log: '打开日志', keep: '继续用现有的', release: '换回正式版', app: '打开下载页',
  },
}

/** What the eye of the mark does for each kind: it looks around while something happens, rests while it is paused, and is a cross when it cannot go on. */
const EYES = { preparing: 'look', downloading: 'look', checking: 'look', error: 'open', offline: 'x', unfit: 'x', space: 'x', folder: 'x', none: 'x', unread: 'x', shell: 'x', done: 'smile' }

/**
 * What the page shows for a status of the update process.
 * @param {any} status `value`: how far the download was, from 0 to 1. `test`: it is for a test version
 * @param {{ language: string, canKeep: boolean }} options
 */
export function pageFor(status, { language, canKeep = false }) {
  const lang = /^zh\b/i.test(language ?? '') ? 'zh' : 'en'
  const texts = TEXTS[lang]
  const kind = status.kind === 'package' ? 'unfit' : status.kind
  const [title, detail] = texts[kind]
  const button = (action, style) => ({ action, label: texts[action], kind: style })
  const leave = canKeep ? button('keep', 'quiet') : button('quit', 'quiet')
  const buttons = {
    preparing: [leave], downloading: [leave], checking: [], done: [],
    offline: [button('retry', 'main')], error: [button('retry', 'main')],
    space: [button('retry', 'main')], folder: [button('retry', 'main')], unfit: [button('log'), button('retry', 'main')], none: [button('retry', 'main')], unread: [button('retry', 'main')],
    shell: [button('quit'), button('app', 'main')],
  }[kind]
  const hasEnded = !['preparing', 'downloading', 'checking', 'done'].includes(kind)
  if (hasEnded && status.test) buttons.unshift(button('release', 'quiet'))
  return {
    language: lang === 'zh' ? 'zh-CN' : 'en', title, detail: detail(status), eye: EYES[kind],
    value: ['checking', 'done'].includes(kind) ? 1 : ['preparing', 'downloading', 'offline', 'error'].includes(kind) ? status.value ?? 0 : undefined,
    buttons: hasEnded && canKeep ? [leave, ...buttons.filter(({ action }) => action !== 'quit')] : buttons,
  }
}

/**
 * @param {object} options
 * @param {Pick<typeof import('electron'), 'app' | 'net' | 'session' | 'shell'>} options.electron
 * @param {boolean} options.again the kernel that is here is not used, but stays until the new copy is good
 * @param {boolean} options.canKeep whether there is one
 * @param {ReturnType<typeof import('./test-warning.mjs').createTestWarning>} options.askAboutTest the warning before the user goes back to the release
 * @param {() => { webContents: import('electron').WebContents } | undefined} options.getView what shows the page
 * @returns {{ done: Promise<'installed' | 'kept' | 'stopped'>, stop: () => Promise<void>, file: string, draw: () => void }}
 *   `file`: the page, and `draw` fills it, which is needed again after it was loaded
 */
export function createSetup({ electron: { app, net, session, shell }, paths, appFolder, build, registry, again, canKeep, askAboutTest, getView }) {
  const { promise: done, resolve: end } = Promise.withResolvers()
  const file = join(appFolder, 'src/setup.html')
  let status = { kind: 'preparing' }
  let value = 0
  let worker
  let stopped = false
  /** Nothing begins by itself while the user is asked about the way back. */
  let isAsking = false

  const isShown = () => view?.webContents.getURL().endsWith('/src/setup.html')
  function draw() {
    if (!isShown()) return
    void askPage(view, `show(${JSON.stringify(pageFor({ value, ...status, test: wantsTest(paths) }, { language: app.getLocale(), canKeep }))})`)
  }
  function set(next) {
    status = next
    if (next.total) value = next.done / next.total
    draw()
  }

  function run(force) {
    if (worker || stopped) return
    set({ kind: 'preparing' })
    // Once it is installed there is nothing more to say: Fishball starts.
    const onStatus = (message) => { if (message.kind !== 'staged') set(message.kind === 'error' && !net.isOnline() ? { kind: 'offline' } : message) }
    worker = startWorker({ session: session.defaultSession, paths, appFolder, build, registry, task: { mode: again ? 'again' : 'first', force }, onStatus })
    worker.closed.then((result) => {
      worker = undefined
      if (stopped || result === undefined) return
      if (result.kind === 'staged') return finish('installed')
      if (status.kind === 'offline') void waitForNetwork()
    })
  }
  async function waitForNetwork() {
    while (!stopped && !worker && status.kind === 'offline') {
      if (!isAsking && net.isOnline()) return run(false)
      await sleep(ONLINE_MS)
    }
  }
  function finish(how) {
    if (stopped) return
    stopped = true
    view?.webContents.off('did-finish-load', draw)
    view?.webContents.off('will-frame-navigate', onLink)
    end(how)
  }

  const actions = {
    retry: () => run(true),
    quit: () => app.quit(),
    release: async () => {
      if (isAsking) return
      isAsking = true
      const answer = await askAboutTest({ isOn: false, language: app.getLocale() })
      isAsking = false
      if (!answer || stopped) return
      await worker?.stop()
      setWantsTest(paths, false)
      run(true)
    },
    app: () => { shell.openExternal(appPage(wantsTest(paths))).catch(() => {}) },
    log: () => shell.showItemInFolder(paths.updateLog),
    keep: async () => { await worker?.stop(); finish('kept') },
  }
  const onLink = ({ url }) => { if (isShown() && url.startsWith(ACTION)) actions[url.slice(ACTION.length)]?.() }
  const view = getView()
  view?.webContents.on('did-finish-load', draw)
  view?.webContents.on('will-frame-navigate', onLink)
  run(false)
  return {
    done, file, draw,
    async stop() { const running = worker; finish('stopped'); await running?.stop() },
  }
}
