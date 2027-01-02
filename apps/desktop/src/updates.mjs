/**
 * All updates, as the user sees them: starts the process that looks for a kernel (update-worker.mjs), looks for a newer app at the same times
 * (app-update.mjs), and tells of both in the menu, a dialog and one small notice. Nothing in a kernel looks for updates of its own.
 */
import { appBuildsUrl, createAppUpdate } from './app-update.mjs'
import { askPage } from './navigation.mjs'
import { keepCurrent, readJson, writeJson } from './runtimes.mjs'
import { appPage } from './test-builds.mjs'
import { dataFor, dataOfTest, setWantsTest, wantsTest } from './test-version.mjs'
import { PRODUCT_NAME } from './paths.mjs'
import { isTest, nameOf, nameOfApp } from './versions.mjs'
import { startWorker } from './worker.mjs'

/** After the page has loaded, so that the search does not slow down the start. */
const START_DELAY_MS = 5_000
/** The app can run for weeks. A sleeping Mac stops timers but not the clock, so an hourly look at the clock is what counts the day. */
const EVERY_MS = 24 * 3_600_000
const CLOCK_MS = 3_600_000
/** How long a notice of a newer app that was put off stays away. The menu always tells. */
const REMIND_MS = 7 * EVERY_MS
const isWindows = process.platform === 'win32'
/** A day and a time, for people. */
export const when = (time, language) => new Date(time).toLocaleString(language, { month: language === 'zh' ? 'long' : 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const TEXTS = {
  en: {
    menu: 'Check for Updates…',
    again: 'Download Fishball Again…',
    againTitle: 'Download Fishball again?',
    againDetail: 'The app starts again and downloads Fishball. What is on this computer stays in use until the new copy has passed its checks. Your data is not touched.',
    againButton: 'Download Again',
    cancel: 'Cancel',
    running: ({ id, dsh }) => `Fishball ${nameOf(id)}, DSH ${dsh}`,
    title: 'Versions and Updates',
    current: () => 'Up to Date',
    staging: ({ version }) => `Fishball ${nameOf(version)} is being downloaded and checked. You can go on working`,
    staged: ({ version }) => `Fishball ${nameOf(version)} is ready. It is used from the next start on`,
    /** The user goes back to a release that cannot read the data as it is. */
    stagedBack: ({ version, time }) => `Restart to return to Fishball ${nameOf(version)} with the data of ${when(time, 'en')}, the data of the test version is kept`,
    shell: () => 'New Fishball version requires a newer Fishball Desktop app',
    none: () => 'No Test Version',
    unread: () => 'Release Too Old',
    unfit: () => 'Test Version Failed Its Check',
    package: ({ version }) => `Fishball ${nameOf(version)} was not installed: its download did not pass the checks`,
    space: () => 'There is not enough free disk space for the update',
    folder: ({ folder }) => `The update could not be saved, as Fishball cannot write to ${folder}. Check its permissions and try again`,
    error: () => 'The update did not work. Check the internet connection and try again',
    // The words of the hosted Fishball's own card, see `withoutPlugins` in dsh-instance.
    withoutPlugins: 'Third-party plugins disabled. Turn off or uninstall the one that causes trouble on the Plugins page, then restart to load the others.',
    developer: 'Developer Options',
    useTest: 'Use Test Versions',
    /** What a newer app comes to, by the kinds in app-update.mjs. */
    app: {
      current: () => 'Up to Date',
      none: () => 'No Installer for This System',
      offline: () => 'Check Failed: GitHub Unreachable',
      limit: () => 'Check Failed: Refused by GitHub',
      broken: () => 'Check Failed: Unreadable Answer from GitHub',
      available: ({ version }) => `Update to ${nameOfApp(version)} Available`,
      downloading: ({ version }) => `Downloading ${nameOfApp(version)}…`,
      ready: ({ version }) => `${nameOfApp(version)} Downloaded`,
      installing: () => 'Installing…',
      download: () => 'Download Failed',
      install: () => 'Installation Failed',
      package: () => 'Download Failed Its Check',
      space: () => 'Not Enough Disk Space',
      folder: ({ folder }) => `Cannot write to ${folder}`,
    },
    appNotice: (text) => `Fishball Desktop: ${text}`,
    both: (kernel, app) => `Updates: Fishball ${nameOf(kernel)}, Fishball Desktop ${nameOfApp(app)}`,
    download: 'Download Update',
    install: isWindows ? 'Quit and Open Installer' : 'Restart to Apply Update',
    page: 'Open Download Page',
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
    running: ({ id, dsh }) => `Fishball ${nameOf(id, true)}，DSH ${dsh}`,
    title: '版本与更新',
    current: () => '已是最新版本',
    staging: ({ version }) => `正在下载并检查 Fishball ${nameOf(version, true)}，你可以继续工作`,
    staged: ({ version }) => `Fishball ${nameOf(version, true)} 已准备好，下次启动时生效`,
    stagedBack: ({ version, time }) => `重启后换回 Fishball ${nameOf(version, true)}，数据恢复到 ${when(time, 'zh')}，测试版的数据会保留`,
    shell: () => '新版 Fishball 需要先更新 Fishball Desktop 应用',
    none: () => '暂无测试版',
    unread: () => '正式版过旧',
    unfit: () => '测试版检查失败',
    package: ({ version }) => `未安装 Fishball ${nameOf(version, true)}：下载内容未通过检查`,
    space: () => '磁盘空间不足，无法更新',
    folder: ({ folder }) => `更新没法保存：不能写入 ${folder}。请检查它的权限后重试`,
    error: () => '更新未完成，请检查网络连接后重试',
    withoutPlugins: '已禁用第三方插件。请在插件页里关掉或卸载出问题的那个，再重启以加载其余的。',
    developer: '开发者选项',
    useTest: '使用测试版',
    app: {
      current: () => '已是最新版本',
      none: () => '暂无此系统的安装包',
      offline: () => '检查失败：无法连接 GitHub',
      limit: () => '检查失败：GitHub 拒绝访问',
      broken: () => '检查失败：GitHub 的回应无法读取',
      available: ({ version }) => `可更新至 ${nameOfApp(version, true)}`,
      downloading: ({ version }) => `${nameOfApp(version, true)} 下载中……`,
      ready: ({ version }) => `${nameOfApp(version, true)} 已下载`,
      installing: () => '安装中……',
      download: () => '下载失败',
      install: () => '安装失败',
      package: () => '下载内容检查失败',
      space: () => '磁盘空间不足',
      folder: ({ folder }) => `无法写入 ${folder}`,
    },
    appNotice: (text) => `Fishball Desktop ${text}`,
    both: (kernel, app) => `可更新：Fishball ${nameOf(kernel, true)}、Fishball Desktop ${nameOfApp(app, true)}`,
    download: '下载更新',
    install: isWindows ? '退出并打开安装程序' : '重新启动以应用更新',
    page: '打开下载页',
    restart: '重新启动以应用更新',
    later: '稍后',
    close: '关闭',
  },
}
export const textsFor = (language) => TEXTS[/^zh\b/i.test(language ?? '') ? 'zh' : 'en']
/** What the user has asked for and the app is doing, by the kinds in app-update.mjs. */
const UNDER_WAY = ['downloading', 'ready', 'installing']
const isStaged = (status) => ['staged', 'stagedBack'].includes(status?.kind)
/** The line for a result of the update process. A release that failed its checks needs a newer app, like one that is refused. A test version may just be broken. */
export const statusText = (texts, status) => texts[status.kind === 'unfit' && !isTest(status.version) ? 'shell' : status.kind](status)

const escape = (text) => text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`)
const ACTION = 'fishball-notice:'
const MENU_ITEM = 'use-test-versions'
/** A page of its own, without scripts. Its links only tell the app which one was clicked. */
const noticePage = (text, buttons) => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Fishball Desktop</title><style>
:root { color-scheme: light dark }
body { margin: 0; height: 100vh; box-sizing: border-box; padding: 12px 14px; display: flex; flex-direction: column; justify-content: space-between;
  font: 13px/1.4 system-ui; color: light-dark(#222, #eee); background: light-dark(#fff, #2a2a2d); border: 1px solid light-dark(#d5d5da, #48484d); border-radius: 10px; cursor: default; user-select: none }
nav { display: flex; justify-content: flex-end; gap: 8px }
a { padding: 3px 10px; border-radius: 6px; color: inherit; text-decoration: none; background: light-dark(#ececf0, #3c3c41) }
a.main { color: #fff; background: #2f6fed }
</style><div role="status">${escape(text)}</div><nav>${buttons.map(([action, label]) => `<a href="${ACTION}${action}"${action === 'close' ? '' : ' class="main"'}>${escape(label)}</a>`).join('')}</nav>`)}`
/** Below the page's header row. At the bottom it would cover the button that sends a message. */
const NOTICE = { width: 340, height: 104, right: 16, top: 56 }

/**
 * @param {object} options
 * @param {Pick<typeof import('electron'), 'app' | 'autoUpdater' | 'dialog' | 'Menu' | 'session' | 'shell' | 'WebContentsView'>} options.electron
 * @param {ReturnType<typeof import('./paths.mjs').appPaths>} options.paths
 * @param {string} options.appFolder
 * @param {string} options.build this build of the app
 * @param {() => string} options.version of the app, as the user reads it
 * @param {string} [options.builds] another place for what comes from GitHub, for tests
 * @param {string} [options.registry] another registry, for tests
 * @param {() => import('electron').BrowserWindow | undefined} options.getWindow
 * @param {ReturnType<typeof import('./test-warning.mjs').createTestWarning>} options.askAboutTest the warning before the user goes to test versions or back
 * @param {() => void} [options.onChange] what `state` says is another thing now
 */
export function createUpdates({ electron: { app, autoUpdater, dialog, Menu, session, shell, WebContentsView }, paths, appFolder, build, version = () => app.getVersion(), registry, builds = process.env.FISHBALL_TEST_BUILDS, getWindow, askAboutTest, onChange = () => {} }) {
  let kernel
  let status
  let worker
  let timer
  let lastLook = 0
  let notice
  /** A dialog of the page is open. */
  let isCovered = false
  let cleaned
  let stopped = false
  /** The user is looking at the dialog, which says it all. */
  let isAsked = false
  const appUpdate = createAppUpdate({ electron: { app, autoUpdater, session }, paths, appFolder, build, base: appBuildsUrl(builds, registry), wantsTest: () => wantsTest(paths), onChange })

  /** The page's language, which the user can set in DSH, or else the system's. */
  async function language() {
    const window = getWindow()
    return (window && await askPage(window, 'document.documentElement.lang')) || app.getLocale()
  }
  const texts = async () => textsFor(await language())

  function closeNotice() {
    if (!notice) return
    const { window, view, place } = notice
    notice = undefined
    if (window.isDestroyed()) return
    window.off('resize', place)
    window.contentView.removeChildView(view)
    view.webContents.close()
  }

  /** At the top right of the window, above the page. It takes no focus and stays until it is clicked away. While a dialog of the page is open it cannot be seen. */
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
    view.setVisible(!isCovered)
    window.on('resize', place)
    view.webContents.on('will-frame-navigate', (event) => {
      event.preventDefault()
      if (!event.url.startsWith(ACTION)) return
      closeNotice()
      steps[event.url.slice(ACTION.length)]?.()
    })
    window.contentView.addChildView(view)
    notice = { window, view, place }
    view.webContents.loadURL(noticePage(text, buttons)).catch(() => {})
  }

  /** What the user can do next. Where they do it, in the notice, the dialog or the page's settings, makes no difference. */
  const steps = { restart, download: updateApp, install: installApp, page: () => { shell.openExternal(appPage(wantsTest(paths))).catch(() => {}) } }
  /** The one step that makes sense now, as a name in `steps`, or undefined. A restart also uses a kernel that is ready. */
  function nextStep() {
    const kind = appUpdate.status?.kind
    if (kind === 'ready') return 'install'
    if (kind === 'available') return appUpdate.canInstall() ? 'download' : 'page'
    if (UNDER_WAY.includes(kind)) return undefined
    // What went wrong is the news then, and a kernel that is ready is used by the next start anyway.
    if (['download', 'install', 'package', 'space', 'folder'].includes(kind)) return 'page'
    return isStaged(status) ? 'restart' : needsNewerApp(status) ? 'page' : undefined
  }
  /** A release that failed its checks counts as one that needs a newer app, see `statusText`. */
  const needsNewerApp = (result) => result?.kind === 'shell' || (result?.kind === 'unfit' && !isTest(result.version))

  /** Downloads the newer app, and says how that went: the user may have gone on working for minutes. */
  async function updateApp() {
    const words = await texts()
    const done = appUpdate.download()
    if (appUpdate.status?.kind === 'downloading') showAppNotice(words)
    await done
    showAppNotice(words)
  }
  /** The app ends with it, unless something went wrong or the user gave no password. */
  async function installApp() {
    await appUpdate.install()
    if (appUpdate.status?.kind !== 'installing') showAppNotice(await texts())
  }
  function showAppNotice(words) {
    // The user may want the other kind of versions by now.
    if (!appUpdate.status) return
    const step = nextStep()
    const { version } = status ?? {}
    const text = appUpdate.status.kind === 'available' && isStaged(status) ? words.both(version, appUpdate.status.version) : words.appNotice(words.app[appUpdate.status.kind](appUpdate.status))
    showNotice(text, step ? [['close', words.later], [step, words[step]]] : [['close', words.close]])
  }
  /** Whether it is time to tell of a newer app, which is then not done again for a week. */
  function isNewsOfApp() {
    const { kind, version: newer } = appUpdate.status ?? {}
    if (kind !== 'available') return false
    const told = readJson(paths.noticedFile)
    if (told?.app?.version === newer && Date.now() - told.app.time < REMIND_MS) return false
    writeJson(paths.noticedFile, { ...told, app: { version: newer, time: Date.now() } })
    return true
  }

  /** The app's normal way to quit, and then a new start. */
  function restart() {
    app.relaunch()
    app.quit()
  }

  async function announce(result) {
    const words = await texts()
    if (!isAsked && isNewsOfApp()) return showAppNotice(words)
    const app = appUpdate.status?.kind
    // The app has a notice of its own then, and its restart uses the kernel too.
    if (result.known || (isStaged(result) && UNDER_WAY.includes(app))) return
    if (isStaged(result)) return showNotice(statusText(words, result), [['close', words.later], ['restart', words.restart]])
    if (!['shell', 'unfit', 'package'].includes(result.kind)) return
    // A newer app is on its way to the user, or they know of it.
    if (needsNewerApp(result) && ['available', ...UNDER_WAY].includes(app)) return
    // Nothing the user can do in here, so say it once for each version. The menu always tells.
    const told = readJson(paths.noticedFile)
    if (told?.version === result.version && told.build === build) return
    writeJson(paths.noticedFile, { ...told, version: result.version, build })
    const step = nextStep()
    showNotice(statusText(words, result), [['close', words.close], ...step ? [[step, words[step]]] : []])
  }

  /** @returns {Promise<void>} resolves once there is something to tell: the result, or that a download has begun */
  function check(force) {
    if (worker) return worker.told
    lastLook = Date.now()
    const looked = appUpdate.look()
    const { promise: told, resolve: tell } = Promise.withResolvers()
    const onStatus = (message) => {
      // The user goes on working, so how far it is does not matter here.
      if (message.kind === 'downloading' || message.kind === 'checking') return
      if (message.kind !== 'staging') worker = undefined
      const found = message.kind === 'staged' ? dataFor(paths, message.version) : undefined
      status = found?.kind === 'copy' ? { ...message, kind: 'stagedBack', time: found.copy.time } : message
      tell()
      onChange()
      // Both results first, so that there is one notice for both.
      if (message.kind !== 'staging') looked.then(() => announce(status)).catch(() => {})
    }
    worker = { told, tell, ...startWorker({ session: session.defaultSession, paths, appFolder, build, registry, task: { mode: 'update', active: kernel.id, force }, onStatus }) }
    return told
  }

  /** The two parts with their versions and what is known of each. */
  const partsNow = (words) => ({
    version: words.running(kernel), ...status && { text: statusText(words, status) },
    app: { version: `${PRODUCT_NAME} ${version()}`, ...appUpdate.status && { text: words.app[appUpdate.status.kind](appUpdate.status) } },
  })

  /** The menu item. The user asked, so a dialog is all right here, and a version that failed gets another try. */
  async function showStatus() {
    if (!kernel) return
    await cleaned
    const looked = appUpdate.look()
    if (!worker && !isStaged(status)) await check(true)
    else if (worker) await worker.told
    if (status.known && !isStaged(status)) { await worker?.closed; await check(true) }
    await looked
    const words = await texts()
    const step = nextStep()
    const { app: shellNow, ...kernelNow } = partsNow(words)
    const window = getWindow()
    const options = {
      type: 'info',
      message: words.title,
      detail: [kernelNow, shellNow].map((part) => `${part.version}\n${part.text}`).join('\n\n'),
      buttons: step ? [words[step], words.later] : ['OK'],
      cancelId: step ? 1 : 0,
      noLink: true,
    }
    const { response } = await (window?.isVisible() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))
    if (response === 0 && step) void steps[step]()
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

  /** What the developer options show: what the dialog says too, and the same next step. */
  async function state() {
    if (!kernel) return undefined
    const words = await texts()
    const step = nextStep()
    return { isOn: wantsTest(paths), isTest: isTest(kernel.id), ...partsNow(words), ...step && { step: { action: step, label: words[step] } } }
  }

  /** Takes test versions, or releases again. The first one is downloaded at once, and like any update used from the next start on. */
  async function useTest(isOn) {
    if (!kernel || isOn === wantsTest(paths)) return
    const left = isOn && !isTest(kernel.id) ? dataOfTest(paths) : undefined
    const answer = await askAboutTest({ isOn, left, language: await language() })
    // Two presses share one answer.
    if (!answer || stopped || isOn === wantsTest(paths)) return
    setWantsTest(paths, isOn, answer)
    // What has been downloaded so far is of the other kind.
    if (isTest(kernel.id) === isOn) keepCurrent(paths, kernel.id)
    const old = worker
    worker = undefined
    status = undefined
    appUpdate.reset()
    closeNotice()
    await old?.stop()
    old?.tell()
    await cleaned
    if (!stopped) await check(true)
  }
  const refreshMenu = () => { const item = Menu?.getApplicationMenu()?.getMenuItemById(MENU_ITEM); if (item) item.checked = wantsTest(paths) }
  const switchTo = (isOn) => {
    const done = useTest(isOn).catch((error) => console.error(`the developer option was not changed: ${error.message}`)).finally(() => { refreshMenu(); onChange() })
    // The click has already changed the menu's tick, and the user has not agreed yet.
    refreshMenu()
    return done
  }

  return {
    state,
    useTest: switchTo,
    steps,
    /** The notice would lie over the buttons of the page's dialogs, such as the settings, so it waits until they are closed. */
    setCovered(isOpen) { isCovered = isOpen; notice?.view.setVisible(!isOpen) },
    /** From the message that a test version does not run: the next start downloads the release. @returns {Promise<boolean>} whether the user wants that */
    async release() {
      const answer = await askAboutTest({ isOn: false, language: app.getLocale() })
      if (!answer || stopped) return false
      setWantsTest(paths, false)
      again()
      return true
    },
    /** Before the app is ready, Electron does not know the language. */
    get menuItems() {
      const words = textsFor(app.getLocale())
      return [
        { label: words.menu, click: () => { isAsked = true; showStatus().catch(() => {}).finally(() => { isAsked = false }) } },
        { label: words.again, click: () => { askAgain().catch(() => {}) } },
        { label: words.developer, submenu: [
          { id: MENU_ITEM, type: 'checkbox', label: words.useTest, checked: wantsTest(paths), click: () => { void switchTo(!wantsTest(paths)) } },
        ] },
      ]
    },
    again,
    /**
     * Call when Fishball runs. `withoutPlugins`: it only started without the user's plugins, see boot.mjs. Old kernels are being removed until
     * `cleaning` resolves, which can take a while. No search begins before that, so that it finds no half of one.
     */
    async begin(running, withoutPlugins, cleaning) {
      kernel = running
      cleaned = cleaning
      onChange()
      if (withoutPlugins) { const words = await texts(); showNotice(words.withoutPlugins, [['close', words.close]]) }
      await cleaned
      if (stopped) return
      const look = () => { if (Date.now() - lastLook >= EVERY_MS) check(false) }
      timer = setTimeout(() => { look(); timer = setInterval(look, CLOCK_MS) }, START_DELAY_MS)
    },
    async stop() {
      stopped = true
      clearTimeout(timer)
      appUpdate.stop()
      await worker?.stop()
    },
  }
}
