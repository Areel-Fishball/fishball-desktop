/** Preload script: the page's only way to native notifications, and where its links are announced. CommonJS, because the window is sandboxed. */
const { contextBridge, ipcRenderer, webFrame } = require('electron')

let callback
let onTestVersion
ipcRenderer.on('fishball:test-version', () => onTestVersion?.())
ipcRenderer.on('fishball:notification-click', (_event, target) => callback?.(target))

contextBridge.exposeInMainWorld('fishballDesktop', {
  /** What the page can count on, see docs/KERNEL.md. A kernel looks here before it uses something new. */
  interface: 1,
  /** @returns {Promise<boolean>} whether the app accepted it; macOS may still refuse to show it */
  notifyCard: (payload) => ipcRenderer.invoke('fishball:notify-card', payload),
  /** One listener at a time. @returns {() => void} removes it */
  onNotificationClick(next) {
    callback = next
    // A click from before the page was ready is sent now.
    ipcRenderer.send('fishball:notification-listener')
    return () => { if (callback === next) callback = undefined }
  },
  /** The switch for test versions. Added with the app 1.6.0. */
  testVersion: {
    /**
     * @param {string} [action] `on`, `off`, or that of `step`
     * @returns {Promise<{ isOn: boolean, isTest: boolean, version: string, text?: string, app: { version: string, text?: string }, step?: { action: string, label: string } } | undefined>}
     *   undefined until the app is ready. `version` and `text`: Fishball with its DSH, and what the last search has led to. `app`: the same for the app itself. `step`: what the user can do now
     */
    state: (action) => ipcRenderer.invoke('fishball:test-version', action),
    /** One listener at a time. Called when the state is another one. @returns {() => void} removes it */
    onChange(next) {
      onTestVersion = next
      return () => { if (onTestVersion === next) onTestVersion = undefined }
    },
  },
})

// Tells the app which links are Fishball's own. A web page in a frame has no part in this script, so it cannot do that. It has to
// arrive before the link does, so the page waits for it.
const announce = (url) => { ipcRenderer.sendSync('fishball:link', String(url)) }
addEventListener('click', (event) => {
  const link = event.composedPath().find((item) => item.localName === 'a' || item.localName === 'area')
  if (link?.href) announce(link.href.baseVal ?? link.href)
}, true)
contextBridge.exposeInMainWorld('fishballLink', announce)
webFrame.executeJavaScript(`{
  const { fishballLink: announce, open } = window
  window.open = function (url, ...rest) {
    try { if (url) announce(new URL(url, document.baseURI).href) } catch { /* not an address */ }
    return open.call(this, url, ...rest)
  }
}`)
