/** Native notifications for Fishball cards. Electron's API comes in as an argument, so this can be tested with plain Node. */
import { fileURLToPath } from 'node:url'
import { isHostPage } from './navigation.mjs'

export const NOTIFICATION_PRELOAD = fileURLToPath(new URL('preload.cjs', import.meta.url))

const ID = /^[\w.:-]{1,200}$/
const FIELDS = {
  id: (value) => typeof value === 'string' && ID.test(value),
  projectId: (value) => value === undefined || (typeof value === 'string' && ID.test(value)),
  title: (value) => typeof value === 'string' && value.trim() !== '' && value.length <= 300,
  body: (value) => typeof value === 'string' && value.length <= 400,
}

/** The known fields of the payload, or undefined. A newer kernel may send more, which this app leaves out. */
export function readCard(payload) {
  if (typeof payload !== 'object' || payload === null) return undefined
  if (!Object.entries(FIELDS).every(([key, valid]) => valid(payload[key]))) return undefined
  const { id, projectId, title, body } = payload
  return { id, projectId, title, body }
}

/**
 * @param {object} options
 * @param {Pick<typeof import('electron'), 'app' | 'ipcMain' | 'Notification'>} options.electron
 * @param {() => string | undefined} options.getOrigin the host's origin
 * @param {() => import('electron').BrowserWindow | undefined} options.getWindow
 * @param {() => void} options.showWindow restores, shows and focuses the window, or opens it again
 */
export function installNotifications({ electron: { app, ipcMain, Notification }, getOrigin, getWindow, showWindow, log = console.error }) {
  /** Kept until they are clicked or closed: a collected object no longer reports its click. */
  const shown = new Map()
  /** The page (its main frame) that listens for clicks, and a click that came while there was none. */
  let listener
  let pending
  const watched = new WeakSet()

  /** The host's page in the window itself, not a document shown inside it. */
  const isOwnPage = ({ sender, senderFrame }) => senderFrame !== null && sender === getWindow()?.webContents
    && senderFrame === sender.mainFrame && isHostPage(senderFrame.url, getOrigin())

  function deliver() {
    if (!pending || !listener || listener.isDestroyed()) return
    listener.send('fishball:notification-click', pending)
    pending = undefined
  }

  function onClick(target) {
    pending = target
    showWindow()
    app.focus({ steal: true })
    deliver()
  }

  ipcMain.handle('fishball:notify-card', (event, payload) => {
    const card = isOwnPage(event) ? readCard(payload) : undefined
    if (!card || !Notification.isSupported()) return false
    const { id, projectId, title, body } = card
    const notification = new Notification({ id, title, body })
    const forget = () => { if (shown.get(id) === notification) shown.delete(id) }
    notification.on('click', () => { forget(); onClick(projectId === undefined ? { id } : { id, projectId }) })
    notification.on('close', forget)
    // The reason is macOS's own, for example that the user has not allowed notifications. The card's text stays out.
    notification.on('failed', (_event, error) => { forget(); log(`notification not shown: ${error}`) })
    shown.set(id, notification)
    notification.show()
    return true
  })

  ipcMain.on('fishball:notification-listener', (event) => {
    if (!isOwnPage(event)) return
    const page = event.sender
    if (!watched.has(page)) {
      watched.add(page)
      // While the page is being loaded again, nobody listens.
      page.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => { if (isMainFrame && !isSameDocument && listener === page) listener = undefined })
    }
    listener = page
    deliver()
  })
}
