import { PRODUCT, UPSTREAM } from '../product.ts'

/** DSH writes its name alone, or after a chat title. Only that last part is swapped, never the chat title. */
export function swapTitle(title: string, from: string, to: string): string {
  if (title === from) return to
  const suffix = ` — ${from}`
  return title.endsWith(suffix) ? `${title.slice(0, -suffix.length)} — ${to}` : title
}

/**
 * ui-layout has its product name compiled in and writes it on every change, so no slot or service reaches it.
 * Watches the page's `<title>` element and nothing else.
 */
export function rebrandTitle(document: Document): () => void {
  const element = document.head.querySelector('title')
  if (!element) return () => {}
  const swap = (from: string, to: string): void => {
    const next = swapTitle(document.title, from, to)
    if (next !== document.title) document.title = next
  }
  const observer = new MutationObserver(() => swap(UPSTREAM, PRODUCT))
  observer.observe(element, { childList: true, characterData: true, subtree: true })
  swap(UPSTREAM, PRODUCT)
  return () => {
    observer.disconnect()
    swap(PRODUCT, UPSTREAM)
  }
}
