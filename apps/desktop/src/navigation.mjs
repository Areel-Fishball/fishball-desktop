/** What the window may load, what goes to the system browser, and how to ask a page something. */
import { setTimeout as sleep } from 'node:timers/promises'

const parse = (url) => { try { return new URL(url) } catch { return undefined } }

/** The page's answer, or undefined. Electron never answers when the page loads itself again after the question. */
export const askPage = (window, source, timeoutMs = 3_000) => Promise.race([
  window.webContents.executeJavaScript(source).catch(() => undefined), sleep(timeoutMs),
])

/** Main frame: pages of the host only. */
export const isHostPage = (url, origin) => origin !== undefined && parse(url)?.origin === origin && /^http:/.test(url)

/** Whether a message comes from the host's page in the window itself, and not from a document shown inside it. */
export const isOwnPage = ({ sender, senderFrame }, window, origin) => senderFrame !== null && sender === window?.webContents
  && senderFrame === sender.mainFrame && isHostPage(senderFrame.url, origin)

/**
 * Frames inside the page: DSH's document preview and side browser show documents and web pages there. They get no
 * more rights than in a browser. Other schemes (file:, custom app links) stay blocked.
 */
export const isFrameContent = (url) => ['http:', 'https:', 'about:', 'blob:', 'data:'].includes(parse(url)?.protocol)

/** Links for the system browser. The host's own pages need its login, so they are no use there. */
export function isExternalLink(url, origin) {
  const target = parse(url)
  return (target?.protocol === 'https:' || target?.protocol === 'http:') && target.origin !== origin
}

/** How long one click or key press lets a page open a link, as in Chromium. */
const ACTIVATION_MS = 5_000
const GESTURES = new Set(['mouseUp', 'keyDown', 'rawKeyDown', 'gestureTap'])

/**
 * Remembers the last click or key press. Each one opens one link at most.
 *
 * Electron does not say which frame wants to open a link, and a web page in DSH's side browser must not use what the user does
 * in Fishball. So Fishball's page announces its links (see preload.cjs), and any other needs a gesture inside a frame.
 */
export function createActivation(now = Date.now) {
  let last = -Infinity
  let inFrame = false
  let announced = { at: -Infinity }
  return {
    /** @param {boolean} [frame] whether it went to a frame inside the page */
    record(type, frame = false) { if (GESTURES.has(type)) { last = now(); inFrame = frame } },
    /** Fishball's own page is about to open this address. */
    announce(url) { announced = { url: parse(url)?.href, at: now() } },
    /** @param {string} [url] missing when the page itself goes there, which no frame can cause */
    consume(url) {
      const own = url === undefined || (parse(url)?.href === announced.url && now() - announced.at <= ACTIVATION_MS)
      if (!own && !inFrame) return false
      const active = now() - last <= ACTIVATION_MS
      last = -Infinity
      announced = { at: -Infinity }
      return active
    },
  }
}

/** Allows something a few times a minute. */
export function createLimit(times, now = Date.now) {
  let past = []
  return () => {
    past = past.filter((time) => now() - time < 60_000)
    if (past.length >= times) return false
    past.push(now())
    return true
  }
}
