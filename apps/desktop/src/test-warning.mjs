/**
 * The warning before the app goes to test versions, and before it goes back to the release. Every way to either asks here. A small window of the app's own,
 * as a dialog of the system cannot make the user wait.
 */
import { join } from 'node:path'
import { askPage } from './navigation.mjs'
import { when } from './updates.mjs'

const ACTION = 'fishball-warning:'
/** How long the user has to look at it before they can agree. */
const SECONDS = 5
const WIDTH = 440
const TEXTS = {
  en: {
    toTest: ['Use test versions?', 'Use Test Versions'],
    toRelease: ['Return to the release?', 'Return to the Release'],
    // What a test version had is kept (test-version.mjs), but a release cannot always read it.
    detail: 'After you return to the release, conversations and tasks from the test version may be lost, and you may not be able to get them back',
    choice: (time) => ['Which data should the test version use?', 'Current Data', `Test Version’s Data (${when(time, 'en')})`],
    wait: (label) => `${label} (%)`,
    cancel: 'Cancel',
  },
  zh: {
    toTest: ['要使用测试版吗？', '使用测试版'],
    toRelease: ['要换回正式版吗？', '换回正式版'],
    detail: '换回正式版后，用测试版时的对话和任务可能会丢失，而且可能无法恢复',
    choice: (time) => ['测试版使用哪份数据？', '当前数据', `测试版数据（${when(time, 'zh')}）`],
    wait: (label) => `${label}（%）`,
    cancel: '取消',
  },
}

/**
 * What the page shows.
 * @param {{ isOn: boolean, language: string, left?: { time: number } }} question `isOn`: to test versions, or else back to the release. `left`: the
 *   data that the last test version left, which the next one can have
 */
export function warningFor({ isOn, language, left }) {
  const lang = /^zh\b/i.test(language ?? '') ? 'zh' : 'en'
  const texts = TEXTS[lang]
  const [title, confirm] = isOn ? texts.toTest : texts.toRelease
  return {
    language: lang === 'zh' ? 'zh-CN' : 'en', title, detail: texts.detail, choice: left && texts.choice(left.time),
    confirm, wait: texts.wait(confirm), cancel: texts.cancel, seconds: SECONDS,
  }
}

/**
 * @param {object} options
 * @param {Pick<typeof import('electron'), 'app' | 'BrowserWindow'>} options.electron
 * @param {string} options.appFolder
 * @param {() => import('electron').BrowserWindow | undefined} options.getWindow
 * @returns {(question: Parameters<typeof warningFor>[0]) => Promise<{ restore: boolean } | undefined>} undefined: the user does not want it, or the app
 *   quits. `restore`: the test version gets the data that the last one left. Asked once more while the window is open, both get its answer
 */
export function createTestWarning({ electron: { app, BrowserWindow }, appFolder, getWindow }) {
  let open
  app.on('before-quit', () => open?.window.destroy())

  return function ask(question) {
    if (open?.isOn === question.isOn) { open.window.focus(); return open.answered }
    open?.window.destroy()
    const { promise: answered, resolve: answer } = Promise.withResolvers()
    const parent = getWindow()
    const window = new BrowserWindow({
      title: 'Fishball Desktop', width: WIDTH, height: 200, useContentSize: true, show: false,
      // On a Mac that is a sheet, which would not be seen on a window that is put away.
      ...parent?.isVisible() && { parent, modal: true },
      resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    })
    const mine = open = { window, answered, isOn: question.isOn }
    const end = (result) => { if (open === mine) open = undefined; answer(result) }
    window.removeMenu()
    window.on('closed', () => end(undefined))
    const { webContents } = window
    webContents.on('render-process-gone', () => { if (!window.isDestroyed()) window.destroy() })
    webContents.on('will-frame-navigate', (event) => {
      event.preventDefault()
      if (!event.url.startsWith(ACTION)) return
      const action = event.url.slice(ACTION.length)
      end(['now', 'then'].includes(action) ? { restore: action === 'then' } : undefined)
      // Not from inside an event of its own page.
      setImmediate(() => { if (!window.isDestroyed()) window.destroy() })
    })
    // Also after the menu's Reload on a Mac.
    webContents.on('did-finish-load', async () => {
      const height = await askPage(window, `show(${JSON.stringify(warningFor(question))})`)
      if (window.isDestroyed()) return
      if (!height) return window.destroy()
      window.setContentSize(WIDTH, height)
      window.show()
      void askPage(window, 'start()')
    })
    window.loadFile(join(appFolder, 'src/test-warning.html')).catch(() => { if (!window.isDestroyed()) window.destroy() })
    return answered
  }
}
