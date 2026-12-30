/** Shows a notification: through the desktop app's bridge, or with the browser's own API. */
import type { Notice } from './cards.ts'

export interface Target { id: string; projectId?: string }
type OnClick = (target: Target) => void

declare global {
  interface Window {
    /** Set by the preload script of the desktop app. */
    fishballDesktop?: {
      notifyCard(payload: Notice): Promise<boolean>
      onNotificationClick(callback: OnClick): () => void
    }
  }
}

export interface Delivery { show(notice: Notice): void; dispose(): void }

function browserDelivery(onClick: OnClick): Delivery {
  const shown = new Set<Notification>()
  const stop = new AbortController()
  let asking = false
  /** Browsers only show the permission prompt after a click, and a prompt is only useful once there was a card. */
  function askOnNextClick(): void {
    if (asking) return
    asking = true
    document.addEventListener('click', () => { void Notification.requestPermission() }, { once: true, capture: true, signal: stop.signal })
  }
  return {
    show({ id, projectId, title, body }) {
      if (!('Notification' in window) || Notification.permission === 'denied') return
      if (Notification.permission === 'default') return askOnNextClick()
      // The tag keeps several open tabs from showing the same card twice.
      const notification = new Notification(title, { body, tag: id })
      shown.add(notification)
      notification.onclose = () => { shown.delete(notification) }
      notification.onclick = () => {
        notification.close()
        window.focus()
        onClick({ id, ...(projectId !== undefined && { projectId }) })
      }
    },
    dispose() {
      stop.abort()
      for (const notification of shown) { notification.onclick = null; notification.close() }
    },
  }
}

export function createDelivery(onClick: OnClick): Delivery {
  const bridge = window.fishballDesktop
  if (!bridge) return browserDelivery(onClick)
  return { show: (notice) => { bridge.notifyCard(notice).catch(() => {}) }, dispose: bridge.onNotificationClick(onClick) }
}
