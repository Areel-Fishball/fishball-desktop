/**
 * The app's own page over Fishball's, at the first start: it shows the download, stays while Fishball starts and loads underneath,
 * and goes once Fishball's guide has drawn the fish at the very place where this page shows it. So nothing flashes in between.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { askPage } from './navigation.mjs'

/** Tells the guide that it is covered (fishball-core, ui/client.guide.js COVER), so that it waits. A kernel without the guide ignores it. */
export const COVERED = '#cover=1'
/** The guide's state on `<html>`: `cover` while it waits. */
const GUIDE_STATE = "document.documentElement.getAttribute('data-fishball-guide')"
const UNCOVER_EVENT = 'fishball:uncover'
/** How long the guide may take to appear on a page that is ready. There is none when Fishball was used before. */
const GUIDE_MS = 2_500
const POLL_MS = 100
/** How long the page says that all is there. */
const DONE_MS = 900
/** Chromium draws no frame of a page that is covered whole. With one row of it open, which has the same colour, the guide can draw the fish before the cover goes. */
const OPEN_PX = 1
/** How long that may take. Without it there is a moment without a fish at worst. */
const FRAME_MS = 500

/**
 * Says that this page goes, which starts a guide that waits with the mark at `at`, and answers once that is on the screen. It is said without a
 * guide too: one that opens later must not wait. A page that has not read its address yet gets it without the cover.
 */
const uncover = (at = null) => `new Promise((done) => {
  if (location.hash === '${COVERED}') history.replaceState(history.state, '', location.pathname + location.search)
  window.dispatchEvent(new CustomEvent('${UNCOVER_EVENT}', { detail: ${JSON.stringify(at)} }))
  requestAnimationFrame(() => requestAnimationFrame(() => done(true)))
})`

/**
 * @param {object} options
 * @param {typeof import('electron').WebContentsView} options.WebContentsView
 * @param {import('electron').BrowserWindow} options.window
 * @param {string} options.colour the window's background
 */
export function createCover({ WebContentsView, window, colour }) {
  const view = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false } })
  let open = 0
  const fit = () => { const { width, height } = window.getContentBounds(); view.setBounds({ x: 0, y: 0, width, height: height - open }) }
  view.setBackgroundColor(colour)
  window.contentView.addChildView(view)
  window.on('resize', fit)
  fit()

  function close() {
    if (view.webContents.isDestroyed()) return
    window.off('resize', fit)
    if (!window.isDestroyed()) { window.contentView.removeChildView(view); window.webContents.focus() }
    view.webContents.close()
  }
  return {
    view, close,
    setColour: (next) => { if (!view.webContents.isDestroyed()) view.setBackgroundColor(next) },
    /** Hands the fish over to Fishball's guide. Without a guide the page just goes. @param {object} page what the page shows at last, see `pageFor` */
    async handOver(page) {
      let state
      for (const end = Date.now() + GUIDE_MS; !state && Date.now() < end; await sleep(POLL_MS)) state = await askPage(window, GUIDE_STATE)
      await askPage(view, `show(${JSON.stringify(page)})`)
      await sleep(DONE_MS)
      if (state === 'cover') { open = OPEN_PX; fit() }
      const at = await askPage(view, 'leave()')
      const told = askPage(window, uncover(at), FRAME_MS)
      // Without a guide there is nothing to wait for, and a page that is covered whole draws no frame.
      if (state === 'cover') await told
      close()
    },
  }
}
