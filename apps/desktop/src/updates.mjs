/** The app's side of kernel updates: starts the update process, and tells the user in the menu, a dialog and a small notice. */
import { askPage } from './navigation.mjs'
import { readJson, writeJson } from './runtimes.mjs'
import { nameOf } from './versions.mjs'
import { startWorker } from './worker.mjs'

/** After the page has loaded, so that the search does not slow down the start. */
const START_DELAY_MS = 5_000
/** The app can run for weeks. A sleeping Mac stops timers but not the clock, so an hourly look at the clock is what counts the day. */
const EVERY_MS = 24 * 3_600_000
const CLOCK_MS = 3_600_000
const TEXTS = {
  en: {
    menu: 'Check for Updates…',
    again: 'Download Fishball Again…',
    againTitle: 'Download Fishball again?',
    againDetail: 'The app starts again and downloads Fishball. What is on this computer stays in use until the new copy has passed its checks. Your data is not touched.',
    againButton: 'Download Again',
    cancel: 'Cancel',
    running: ({ id, dsh }, app) => `Fishball ${nameOf(id)}, DSH ${dsh}, app ${app}`,
    current: () => 'Fishball is up to date.',
    staging: ({ version }) => `Fishball ${nameOf(version)} is being downloaded and checked. You can go on working.`,
    staged: ({ version }) => `Fishball ${nameOf(version)} is ready. It is used from the next start on.`,
    shell: () => 'New Fishball version requires a newer Fishball Desktop app',
    package: ({ version }) => `Fishball ${nameOf(version)} was not installed: its download did not pass the checks.`,
    space: () => 'There is not enough free disk space for the update.',
    folder: ({ folder }) => `The update could not be saved, as Fishball cannot write to ${folder}. Check its permissions and try again.`,
    error: () => 'The update did not work. Check the internet connection and try again.',
    // The words of the hosted Fishball's own card, see `withoutPlugins` in dsh-instance.
    withoutPlugins: 'Third-party plugins disabled. Turn off or uninstall the one that causes trouble on the Plugins page, then restart to load the others.',
    restart: 'Restart to Apply Update',
    later: 'Later',
    close: 'Close',
  },
  zh: {
    menu: '检查更新…',
    again: '重新下载 Fishball…',
    againTitle: '要重新下载 Fishball 吗？',
    againDetail: 'app 会重新启动并下载 Fishball。新的一份通过检查之前，现有的会一直留着。你的数据不受影响。',
    againButton: '重新下载',
    cancel: '取消',
    running: ({ id, dsh }, app) => `Fishball ${nameOf(id, true)}，DSH ${dsh}，app ${app}`,
    current: () => 'Fishball 已是最新版本。',
    staging: ({ version }) => `正在下载并检查 Fishball ${nameOf(version, true)}，你可以继续工作。`,
    staged: ({ version }) => `Fishball ${nameOf(version, true)} 已准备好，下次启动时生效。`,
    shell: () => '新版 Fishball 需要先更新 Fishball Desktop 应用',
    package: ({ version }) => `未安装 Fishball ${nameOf(version, true)}：下载内容未通过检查。`,
    space: () => '磁盘空间不足，无法更新。',
    folder: ({ folder }) => `更新没法保存：不能写入 ${folder}。请检查它的权限后重试。`,
    error: () => '更新未完成。请检查网络连接后重试。',
    withoutPlugins: '已禁用第三方插件。请在插件页里关掉或卸载出问题的那个，再重启以加载其余的。',
    restart: '重新启动以应用更新',
    later: '稍后',
    close: '关闭',
  },
}
export const textsFor = (language) => TEXTS[/^zh\b/i.test(language ?? '') ? 'zh' : 'en']
/** The line for a result of the update process. A kernel that failed its checks needs a newer app, like one that is refused. */
export const statusText = (texts, status) => texts[status.kind === 'unfit' ? 'shell' : status.kind](status)

const escape = (text) => text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`)
const ACTION = 'fishball-notice:'
/** A page of its own, without scripts. Its links only tell the app which one was clicked. */
const noticePage = (text, buttons) => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Fishball Desktop</title><style>
:root { color-scheme: light dark }
body { margin: 0; height: 100vh; box-sizing: border-box; padding: 12px 14px; display: flex; flex-direction: column; justify-content: space-between;
  font: 13px/1.4 system-ui; color: light-dark(#222, #eee); background: light-dark(#fff, #2a2a2d); border: 1px solid light-dark(#d5d5da, #48484d); border-radius: 10px; cursor: default; user-select: none }
nav { display: flex; justify-content: flex-end; gap: 8px }
a { padding: 3px 10px; border-radius: 6px; color: inherit; text-decoration: none; background: light-dark(#ececf0, #3c3c41) }
a.main { color: #fff; background: #2f6fed }
</style><div role="status">${escape(text)}</div><nav>${buttons.map(([action, label]) => `<a href="${ACTION}${action}"${action === 'restart' ? ' class="main"' : ''}>${escape(label)}</a>`).join('')}</nav>`)}`
/** Below the page's header row. At the bottom it would cover the button that sends a message. */
const NOTICE = { width: 340, height: 104, right: 16, top: 56 }

/**
 * @param {object} options
 * @param {Pick<typeof import('electron'), 'app' | 'dialog' | 'session' | 'WebContentsView'>} options.electron
 * @param {ReturnType<typeof import('./paths.mjs').appPaths>} options.paths
 * @param {string} options.appFolder
 * @param {string} options.build this build of the app
 * @param {() => string} options.version of the app, as the user reads it
 * @param {string} [options.registry] another registry, for tests
 * @param {() => import('electron').BrowserWindow | undefined} options.getWindow
 */
export function createUpdates({ electron: { app, dialog, session, WebContentsView }, paths, appFolder, build, version = () => app.getVersion(), registry, getWindow }) {
  let kernel
  let status
  let worker
  let timer
  let lastLook = 0
  let notice
  let cleaned
  let stopped = false

  /** The page's language, which the user can set in DSH, or else the system's. */
  async function texts() {
    const window = getWindow()
    const page = window && await askPage(window, 'document.documentElement.lang')
    return textsFor(page || app.getLocale())
  }

  function closeNotice() {
    if (!notice) return
    const { window, view, place } = notice
    notice = undefined
    if (window.isDestroyed()) return
    window.off('resize', place)
    window.contentView.removeChildView(view)
    view.webContents.close()
  }

  /** At the top right of the window, above the page. It takes no focus and stays until it is clicked away. */
  function showNotice(text, buttons) {
    closeNotice()
    const window = getWindow()
    if (!window) return
    const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, focusOnNavigation: false } })
    view.setBackgroundColor('#00000000')
    const place = () => {
      view.setBounds({ x: window.getContentBounds().width - NOTICE.width - NOTICE.right, y: NOTICE.top, width: NOTICE.width, height: NOTICE.height })
    }
    place()
    window.on('resize', place)
    view.webContents.on('will-frame-navigate', (event) => {
      event.preventDefault()
      if (!event.url.startsWith(ACTION)) return
      closeNotice()
      if (event.url === `${ACTION}restart`) restart()
    })
    window.contentView.addChildView(view)
    notice = { window, view, place }
    view.webContents.loadURL(noticePage(text, buttons)).catch(() => {})
  }

  /** The app's normal way to quit, and then a new start. */
  function restart() {
    app.relaunch()
    app.quit()
  }

  async function announce(result) {
    const words = await texts()
    if (result.known) return
    if (result.kind === 'staged') return showNotice(statusText(words, result), [['close', words.later], ['restart', words.restart]])
    if (!['shell', 'unfit', 'package'].includes(result.kind)) return
    // Nothing the user can do in here, so say it once for each version. The menu always tells.
    const told = readJson(paths.noticedFile)
    if (told?.version === result.version && told.build === build) return
    writeJson(paths.noticedFile, { version: result.version, build })
    showNotice(statusText(words, result), [['close', words.close]])
  }

  /** @returns {Promise<void>} resolves once there is something to tell: the result, or that a download has begun */
  function check(force) {
    if (worker) return worker.told
    lastLook = Date.now()
    const { promise: told, resolve: tell } = Promise.withResolvers()
    const onStatus = (message) => {
      // The user goes on working, so how far it is does not matter here.
      if (message.kind === 'downloading' || message.kind === 'checking') return
      if (message.kind !== 'staging') worker = undefined
      status = message
      tell()
      if (message.kind !== 'staging') announce(message).catch(() => {})
    }
    worker = { told, ...startWorker({ session: session.defaultSession, paths, appFolder, build, registry, task: { mode: 'update', active: kernel.id, force }, onStatus }) }
    return told
  }

  /** The menu item. The user asked, so a dialog is all right here, and a version that failed gets another try. */
  async function showStatus() {
    if (!kernel) return
    await cleaned
    if (!worker && status?.kind !== 'staged') await check(true)
    else if (worker) await worker.told
    if (status.known && status.kind !== 'staged') { await worker?.closed; await check(true) }
    const words = await texts()
    const canRestart = status.kind === 'staged'
    const window = getWindow()
    const options = {
      type: 'info',
      message: words.running(kernel, version()),
      detail: statusText(words, status),
      buttons: canRestart ? [words.restart, words.later] : ['OK'],
      cancelId: canRestart ? 1 : 0,
    }
    const { response } = await (window?.isVisible() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))
    if (canRestart && response === 0) restart()
  }

  /** For a kernel that is damaged. The next start downloads it once more, see setup.mjs. */
  async function askAgain() {
    if (!kernel) return
    const words = await texts()
    const window = getWindow()
    const options = { type: 'question', message: words.againTitle, detail: words.againDetail, buttons: [words.againButton, words.cancel], defaultId: 1, cancelId: 1 }
    const { response } = await (window?.isVisible() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))
    if (response === 0) again()
  }
  function again() {
    writeJson(paths.againFile, {})
    restart()
  }

  return {
    menuItems: [
      { label: textsFor(app.getLocale()).menu, click: () => { showStatus().catch(() => {}) } },
      { label: textsFor(app.getLocale()).again, click: () => { askAgain().catch(() => {}) } },
    ],
    again,
    /**
     * Call when Fishball runs. `withoutPlugins`: it only started without the user's plugins, see boot.mjs. Old kernels are being removed until
     * `cleaning` resolves, which can take a while. No search begins before that, so that it finds no half of one.
     */
    async begin(running, withoutPlugins, cleaning) {
      kernel = running
      cleaned = cleaning
      if (withoutPlugins) { const words = await texts(); showNotice(words.withoutPlugins, [['close', words.close]]) }
      await cleaned
      if (stopped) return
      const look = () => { if (Date.now() - lastLook >= EVERY_MS) check(false) }
      timer = setTimeout(() => { look(); timer = setInterval(look, CLOCK_MS) }, START_DELAY_MS)
    },
    async stop() {
      stopped = true
      clearTimeout(timer)
      await worker?.stop()
    },
  }
}
