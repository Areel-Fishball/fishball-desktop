/** The developer options for Fishball's own page, which shows them in its settings. See `testVersion` in preload.cjs. The app's menu has the switch too. */
import { isHostPage, isOwnPage } from './navigation.mjs'

const CHANNEL = 'fishball:test-version'

/**
 * @param {object} options
 * @param {Pick<typeof import('electron'), 'ipcMain'>} options.electron
 * @param {() => string | undefined} options.getOrigin the host's origin
 * @param {() => import('electron').BrowserWindow | undefined} options.getWindow
 * @param {{ state: () => Promise<any>, useTest: (isOn: boolean) => Promise<void>, restart: () => void, openAppPage: () => void }} options.updates
 * @returns {() => void} tells the page that the state is another one
 */
export function installDeveloperOptions({ electron: { ipcMain }, getOrigin, getWindow, updates }) {
  const actions = { on: () => updates.useTest(true), off: () => updates.useTest(false), restart: updates.restart, app: updates.openAppPage }
  ipcMain.handle(CHANNEL, async (event, action) => {
    if (!isOwnPage(event, getWindow(), getOrigin())) return undefined
    // A download takes minutes, and how it goes is in the state.
    if (Object.hasOwn(actions, action)) void actions[action]()
    return updates.state()
  })
  return () => {
    const page = getWindow()?.webContents
    if (page && isHostPage(page.getURL(), getOrigin())) page.send(CHANNEL)
  }
}
