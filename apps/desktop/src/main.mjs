/** The Electron main process: one window on the DSH host of a kernel, which is downloaded at the first start. */
import { app, autoUpdater, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, Notification, powerMonitor, session, shell, WebContentsView } from 'electron'
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { startKernel } from './boot.mjs'
import { COVERED, createCover } from './cover.mjs'
import { installDeveloperOptions } from './developer-options.mjs'
import { failureText, startHost } from './host.mjs'
import { askPage, createActivation, createLimit, isExternalLink, isFrameContent, isHostPage, isOwnPage } from './navigation.mjs'
import { installNotifications, NOTIFICATION_PRELOAD } from './notifications.mjs'
import { appPaths, PRODUCT_NAME, PROFILE } from './paths.mjs'
import { freeSpace } from './platform.mjs'
import { chooseKernel, cleanUp, dataRuntime, HOST, nextRuntime, readJson } from './runtimes.mjs'
import { createSetup, pageFor } from './setup.mjs'
import { forgetWayBack, setWantsTest, wantsTest } from './test-version.mjs'
import { createTestWarning } from './test-warning.mjs'
import { createUpdates } from './updates.mjs'
import { isTest, isTestVersion, nameOf, nameOfApp } from './versions.mjs'

const paths = appPaths()
const appFolder = realpathSync(app.getAppPath())
const { build = 'dev' } = readJson(join(appFolder, 'package.json'))
const isMac = process.platform === 'darwin'
const isChinese = () => /^zh\b/i.test(app.getLocale())
/** What people read. A build of the branch `staging` always says what it is. */
const ownVersion = () => nameOfApp(app.getVersion(), isChinese())
const windowTitle = () => (isTestVersion(app.getVersion()) ? `${PRODUCT_NAME} ${ownVersion()}` : PRODUCT_NAME)

// Before anything else: the single-instance lock is kept in userData.
app.setName(PRODUCT_NAME)
app.setPath('userData', paths.userData)
app.setPath('sessionData', paths.userData)
app.setAppLogsPath(paths.logs)
// Under this name Windows shows notifications. The installer registers it.
app.setAppUserModelId('app.fishball.desktop')
// Nothing is stored encrypted, so do not ask for access to the login keychain.
app.commandLine.appendSwitch('use-mock-keychain')
// The page keeps working while the window is hidden or covered. It still knows that it is hidden, and draws nothing.
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-renderer-backgrounding')

/** Page features the host may use. Everything else (camera, location, ...) is refused. */
const PERMISSIONS = new Set(['clipboard-sanitized-write', 'clipboard-read', 'notifications', 'fullscreen'])

/**
 * On the Mac, room above the page's own controls: the window controls are centred on DSH's header row. Elsewhere the window has the system's own
 * frame: the controls would be on the right, over buttons of DSH, and without a frame there is no place for the menu.
 */
const FRAME = isMac ? { titleBarStyle: 'hidden', titleBarOverlay: { height: 40 }, trafficLightPosition: { x: 16, y: 18 } } : {}
/** The kernel's own, as it follows DSH's page. */
let titlebarCss = ''

/** macOS has its own. Elsewhere Chromium would fetch a dictionary from Google. */
const SPELLCHECK = isMac
/** How the installer for Windows ends the app before it replaces or removes it. */
const QUIT = '--quit'

let host
/** The host's origin, known once it runs. */
let origin
/** The download page, while there is no kernel. */
let setup
/** The app's own page over the window's, from the first download until Fishball's page has taken over. */
let cover
let window
let quitting = false
let stopped = false

/** DSH's own page colours, until a page has told us the user's. */
const backgrounds = { light: '#ffffff', dark: '#151517' }
try { Object.assign(backgrounds, JSON.parse(readFileSync(paths.backgroundFile, 'utf8'))) } catch { /* first run */ }
/** The page may be set to a theme other than the system's, so its colour is remembered for each system theme. */
const systemTheme = () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')

/** Use the page's colour for the window too, now and at the next start, so no other colour flashes up. */
function followPageColour(colour) {
  if (!/^#[0-9a-f]{6}$/i.test(colour ?? '')) return
  window?.setBackgroundColor(colour)
  cover?.setColour(colour)
  if (backgrounds[systemTheme()] === colour) return
  backgrounds[systemTheme()] = colour
  try { writeFileSync(paths.backgroundFile, JSON.stringify(backgrounds)) } catch { /* only a colour */ }
}

/** Fishball's page, or before that the one that says it is starting. */
function loadPage() {
  const loading = origin ? window.loadURL(origin) : window.loadFile(join(appFolder, 'src/starting.html'))
  loading.catch(() => {})
}
/** A page that ends again and again would only keep the Mac busy. Then it is up to the user, see `showWindow`. */
const mayReload = createLimit(3)

function showWindow() {
  if (window) {
    if (window.webContents.isCrashed()) loadPage()
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
    return
  }
  window = new BrowserWindow({
    title: windowTitle(),
    width: 1280,
    height: 840,
    minWidth: 720,
    minHeight: 480,
    ...FRAME,
    backgroundColor: backgrounds[systemTheme()],
    ...process.platform === 'linux' && { icon: join(appFolder, 'icon.png') },
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: SPELLCHECK, preload: NOTIFICATION_PRELOAD },
  })
  // As usual on macOS, closing the window only puts it away: page and host go on, and the Dock icon brings it back.
  // Elsewhere nothing would bring it back, so closing it quits.
  window.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    if (!isMac) return app.quit()
    if (!window.isFullScreen()) return window.hide()
    // Hiding a fullscreen window would leave its empty space behind.
    window.once('leave-full-screen', () => window?.hide())
    window.setFullScreen(false)
  })
  window.on('closed', () => { window = undefined })
  window.webContents.on('did-navigate', (_event, url) => {
    if (isHostPage(url, origin)) window.webContents.insertCSS(titlebarCss).catch(() => {})
  })
  // DSH keeps the page's theme-color equal to its background.
  window.webContents.on('did-change-theme-color', (_event, colour) => followPageColour(colour))
  // Otherwise the window stays empty: closing it only hides it.
  window.webContents.on('render-process-gone', (_event, { reason }) => {
    if (quitting || reason === 'clean-exit') return
    console.error(`the page ended: ${reason}`)
    if (mayReload()) loadPage()
  })
  // The page title carries DSH's name.
  window.on('page-title-updated', (event) => event.preventDefault())
  loadPage()
}

// Before the page has loaded, the system decides.
nativeTheme.on('updated', () => {
  if (origin) return
  window?.setBackgroundColor(backgrounds[systemTheme()])
  cover?.setColour(backgrounds[systemTheme()])
})

installNotifications({ electron: { app, ipcMain, Notification }, getOrigin: () => origin, getWindow: () => window, showWindow })

const askAboutTest = createTestWarning({ electron: { app, BrowserWindow }, appFolder, getWindow: () => window })
const updates = createUpdates({
  electron: { app, autoUpdater, dialog, Menu, session, shell, WebContentsView }, paths, appFolder, build, version: ownVersion, registry: process.env.FISHBALL_REGISTRY, getWindow: () => window,
  askAboutTest,
  onChange: () => tellPage(),
})
const tellPage = installDeveloperOptions({ electron: { ipcMain }, getOrigin: () => origin, getWindow: () => window, updates })
ipcMain.on('fishball:dialog', (event, isOpen) => { if (isOwnPage(event, window, origin)) updates.setCovered(isOpen === true) })

app.on('web-contents-created', (_event, contents) => {
  const activation = createActivation()
  contents.on('input-event', (_input, { type }) => activation.record(type, Boolean(contents.focusedFrame?.parent)))
  contents.ipc.on('fishball:link', (event, url) => {
    if (event.senderFrame === contents.mainFrame) activation.announce(url)
    event.returnValue = null
  })
  const openOutside = (url, ownUrl) => {
    if (isExternalLink(url, origin) && activation.consume(ownUrl)) shell.openExternal(url).catch(() => {})
  }
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame ? isHostPage(event.url, origin) : isFrameContent(event.url)) return
    event.preventDefault()
    if (event.isMainFrame) openOutside(event.url)
  })
  contents.on('will-redirect', (event) => {
    if (!(event.isMainFrame ? isHostPage(event.url, origin) : isFrameContent(event.url))) event.preventDefault()
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
  contents.setWindowOpenHandler(({ url }) => {
    openOutside(url, url)
    return { action: 'deny' }
  })
})

/** Log in from here, so the token never becomes a page address. */
async function logIn(url) {
  const response = await session.defaultSession.fetch(url)
  if (!response.ok) throw new Error(`The Fishball host refused the login (status ${response.status}).`)
  origin = new URL(url).origin
}

/** Something is shown, and it is Fishball's page unless the user has switched Fishball off. */
const isPageReady = (withFishball) => `document.readyState === 'complete' && !!document.body?.innerText.trim()
  && (${!withFishball} || document.documentElement.getAttributeNames().some((name) => name.startsWith('data-fishball')))`
/** Usually about two seconds. */
const PAGE_TIMEOUT_MS = 120_000

const profile = () => readJson(join(paths.dshHome, 'profiles', PROFILE, 'package.json'))
/** Whether the user has added plugins, or switched on some of DSH's. The kernel notes which bundles it brings. */
function hasPlugins() {
  const { dsh, fishballDesktop } = profile() ?? {}
  return dsh?.profile?.bundles?.some((name) => !fishballDesktop?.seen?.includes(name)) ?? false
}

async function openPage(url) {
  await logIn(url)
  const condition = isPageReady(profile().dsh.profile.bundles.includes('fishball-core'))
  window?.loadURL(cover ? new URL(COVERED, origin).href : origin).catch(() => {})
  for (const end = Date.now() + PAGE_TIMEOUT_MS; Date.now() < end; await sleep(200)) {
    if (quitting) return
    if (window && isHostPage(window.webContents.getURL(), origin) && await askPage(window, condition)) return
  }
  throw new Error('The Fishball page did not load.')
}

async function reportFailure(error) {
  if (quitting) return
  const { response } = await dialog.showMessageBox({
    type: 'error',
    ...failureText(error, { logFile: paths.hostLog, free: freeSpace(paths.root), isChinese: isChinese(), isTest: isTest(dataRuntime(paths)) }),
    defaultId: 0,
  })
  if (response === 1) shell.showItemInFolder(paths.hostLog)
  if (response === 2) return updates.again()
  // Without their yes the user is where they were.
  if (response === 3) return await updates.release() ? undefined : reportFailure(error)
  app.quit()
}

/** Downloads a kernel when there is none, or when the user wants it once more. */
async function prepareKernel() {
  const again = existsSync(paths.againFile)
  const canKeep = chooseKernel(paths, build) !== undefined
  if (canKeep && !again) return
  cover = createCover({ WebContentsView, window, colour: backgrounds[systemTheme()] })
  setup = createSetup({ electron: { app, net, session, shell }, paths, appFolder, build, registry: process.env.FISHBALL_REGISTRY, again, canKeep, askAboutTest, getView: () => cover.view })
  cover.view.webContents.loadFile(setup.file).catch(() => {})
  cover.view.webContents.focus()
  const how = await setup.done
  if (how === 'stopped') return
  rmSync(paths.againFile, { force: true })
  setup = undefined
  if (how === 'kept' && wantsTest(paths) !== isTest(nextRuntime(paths))) setWantsTest(paths, !wantsTest(paths))
  if (how === 'kept') uncover()
}
function uncover() { cover?.close(); cover = undefined }

async function start() {
  // Without a language it asks for none. Switched off alone, it still would.
  if (!SPELLCHECK) { session.defaultSession.setSpellCheckerLanguages([]); session.defaultSession.setSpellCheckerEnabled(false) }
  session.defaultSession.setPermissionRequestHandler((_contents, permission, done, details) => {
    done(PERMISSIONS.has(permission) && isHostPage(details.requestingUrl, origin))
  })
  session.defaultSession.setPermissionCheckHandler((_contents, permission, requestingOrigin) => (
    PERMISSIONS.has(permission) && isHostPage(requestingOrigin, origin)
  ))
  app.setAboutPanelOptions({ applicationName: PRODUCT_NAME, applicationVersion: ownVersion(), copyright: 'Copyright 2026 Arrosin', ...!isMac && { iconPath: join(appFolder, 'icon.png') } })
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...isMac ? [
      { role: 'appMenu', submenu: [
        { role: 'about' }, ...updates.menuItems, { type: 'separator' }, { role: 'services' }, { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
      ] },
      { role: 'fileMenu' },
    ] : [{ label: 'Fishball', submenu: [...updates.menuItems, { type: 'separator' }, { role: 'about' }, { role: 'quit' }] }],
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ]))
  showWindow()
  try {
    await prepareKernel()
    if (quitting) return
    const { kernel, withoutPlugins } = await startKernel({
      paths,
      build,
      async start({ folder, packages }, options) {
        if (origin) { origin = undefined; window?.loadFile(join(appFolder, 'src/starting.html')) }
        titlebarCss = readFileSync(join(folder, 'kernel/titlebar.css'), 'utf8')
        host = await startHost({ entry: join(realpathSync(folder), HOST), packages: realpathSync(packages), app: appFolder, paths, ...options })
        // It was too early to stop it when the user quit.
        if (quitting) await host.stop()
        return host
      },
      open: openPage,
      hasPlugins,
      isQuitting: () => quitting,
    })
    if (quitting) return
    await cover?.handOver(pageFor({ kind: 'done' }, { language: app.getLocale() }))
    cover = undefined
    // Whoever tries a test version should always see that, and which one.
    if (isTest(kernel.id)) window?.setTitle(`${PRODUCT_NAME} ${nameOf(kernel.id, isChinese())}`)
    const cleaned = Promise.all([cleanUp(paths, kernel, build), forgetWayBack(paths, kernel.id)]).catch((error) => console.error(`old versions were not removed: ${error.message}`))
    await updates.begin(kernel, withoutPlugins, cleaned)
  } catch (error) {
    uncover()
    return reportFailure(error)
  }
  const how = await host.exited
  return reportFailure(new Error(`The Fishball host ${how}.`))
}

if (app.requestSingleInstanceLock() && !process.argv.includes(QUIT)) {
  app.on('second-instance', (_event, argv) => { if (argv.includes(QUIT)) app.quit(); else showWindow() })
  app.on('activate', showWindow)
  app.on('window-all-closed', () => {})
  app.on('before-quit', (event) => {
    quitting = true
    if (stopped || !(host || setup)) return
    event.preventDefault()
    // The page may object to being closed, so it is not asked.
    window?.destroy()
    Promise.allSettled([host?.stop(), setup?.stop(), updates.stop()]).finally(() => { stopped = true; app.quit() })
  })
  // On a Mac, for a newer app. `before-quit` comes only once all windows are closed, and ours would only hide.
  autoUpdater.on('before-quit-for-update', () => { quitting = true; window?.destroy() })
  app.whenReady().then(() => {
    // Do not hold up a logout or shutdown. The host stops by itself when the app is gone.
    powerMonitor.on('shutdown', () => { stopped = true })
    return start()
  })
} else {
  app.quit()
}
