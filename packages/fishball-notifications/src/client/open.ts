/**
 * Opens a card: Fishball's conversation, the card's project on the Task Board, then the card itself.
 * The board can be asked for a project since fishball-core 1.4.0. For the rest there is no call, so this presses buttons,
 * found by their data attributes. Those are the same in every language, but check them on each fishball-core upgrade.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Project } from './cards.ts'
import type { Target } from './deliver.ts'
import type { Tracker } from './tracker.ts'

/** Generous, as the page may still be loading after a reload. */
const WAIT_MS = 15_000
const STEP_MS = 50
/** One turn of the deck, including its animation. */
const TURN_MS = 1_000

/** The few members used of services that have no published types here. */
interface Services {
  layout?: { selectPanel(id: null): void }
  uiWorkspace?: { openSession(id: string): void }
  uiSession?: { adapter: { current: { getSnapshot(): { key?: string } } } }
  sessions?: { list: { getSnapshot(): { byId: Record<string, unknown> } } }
  sidebarRight?: { openTab(kind: string): void }
  fishballTaskboardView?: { openProject(target: { sessionId: string; projectId: string }): void }
}

const visible = (selector: string, root: ParentNode = document): HTMLElement | undefined =>
  [...root.querySelectorAll<HTMLElement>(selector)].find((element) => element.getClientRects().length > 0)
const attribute = (name: string, value: string) => `[${name}="${CSS.escape(value)}"]`

/** The project's ancestors from the top, itself last. */
export function pathTo(projects: Project[], id: string): string[] {
  const path: string[] = []
  for (let at = projects.find((project) => project.id === id); at && !path.includes(at.id);) {
    path.unshift(at.id)
    const parent: string | null = at.parent_project_id
    at = projects.find((project) => project.id === parent)
  }
  return path
}

export function createOpener(ctx: Context, tracker: Tracker): { open(target: Target): Promise<void>; dispose(): void } {
  let current = new AbortController()
  const service = <Name extends keyof Services>(name: Name) => ctx.get(name as never) as Services[Name]

  /** The first truthy answer, or undefined after `limit`. Throws when a later click or the plugin's end takes over. */
  async function until<T>(signal: AbortSignal, read: () => T | undefined | false | null, limit = WAIT_MS): Promise<T | undefined> {
    for (const end = Date.now() + limit; ; await new Promise((done) => setTimeout(done, STEP_MS))) {
      signal.throwIfAborted()
      const value = read()
      if (value) return value
      if (Date.now() >= end) return undefined
    }
  }

  /** Settings and other dialogs lie over the page. Escape closes them, and those that must be answered stay. */
  async function closeDialogs(signal: AbortSignal): Promise<void> {
    for (let dialog = visible('[role=dialog][aria-modal=true]'); dialog;) {
      const open = dialog
      open.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
      if (!await until(signal, () => !open.isConnected, TURN_MS)) return
      dialog = visible('[role=dialog][aria-modal=true]')
    }
  }

  async function openConversation(signal: AbortSignal): Promise<boolean> {
    const manager = await until(signal, () => {
      const id = tracker.managerSessionId
      return id !== undefined && service('sessions')?.list.getSnapshot().byId[id] !== undefined && id
    })
    if (!manager) return false
    const shows = () => service('uiSession')?.adapter.current.getSnapshot().key === manager
    service('layout')?.selectPanel(null)
    if (!shows()) service('uiWorkspace')?.openSession(manager)
    return await until(signal, shows) === true
  }

  async function openProject(signal: AbortSignal, id: string): Promise<void> {
    const board = await until(signal, () => tracker.currentBoard)
    const path = board ? pathTo(board.projects, id) : []
    // Deleted since. The conversation is open, and any other project would be the wrong one.
    if (path.length === 0) return
    const root = () => visible('[data-fishball-taskboard]')
    const find = (selector: string) => { const scope = root(); return scope && visible(selector, scope) }
    const isShown = (step: string) => find(`[data-fishball-breadcrumb] ${attribute('data-fishball-quote', step)}`)
    const view = service('fishballTaskboardView')
    if (view && tracker.managerSessionId) {
      view.openProject({ sessionId: tracker.managerSessionId, projectId: id })
      await until(signal, () => isShown(id))
      return
    }
    // Up to fishball-core 1.3.1.
    service('sidebarRight')?.openTab('fishball-taskboard')
    // The board opens where the user left it. Every place but its first screen has a way back there.
    await until(signal, () => find('[data-fishball-crumb=home], [data-fishball-pulse], [data-fishball-zone]'))
    find('[data-fishball-crumb=home]')?.click()
    await until(signal, () => !find('[data-fishball-crumb=home]'), TURN_MS)
    find('[data-fishball-action=clear-filter]')?.click()
    for (const step of path) {
      const folder = attribute('data-fishball-project', step)
      // A project whose tasks are all closed is hidden until asked for.
      if (!await until(signal, () => find(folder), TURN_MS)) find('[data-fishball-action=toggle-completed][aria-pressed=false]')?.click()
      const button = await until(signal, () => find(folder), TURN_MS)
      if (!button) return
      button.click()
      await until(signal, () => isShown(step), TURN_MS)
    }
  }

  async function showCard(signal: AbortSignal, cardId: string): Promise<void> {
    if (!tracker.isOpen(cardId)) return
    // After the project: a click outside the open deck closes it.
    const opened = await until(signal, () => visible('[data-fishball-deck-front]') ?? visible('[data-fishball-asks-toggle]'))
    if (opened?.matches('[data-fishball-asks-toggle]')) opened.click()
    // A deck entry is one question; its key is the card's id and the question's.
    const keyOf = (element: HTMLElement | undefined) => element?.getAttribute('data-fishball-deck-card') ?? undefined
    const isWanted = (key: string | undefined) => key !== undefined && (JSON.parse(key) as string[])[0] === cardId
    const front = () => keyOf(visible('[data-fishball-deck-front]'))
    const seen = new Set<string>()
    for (let key = await until(signal, front); key !== undefined && !isWanted(key) && !seen.has(key);) {
      seen.add(key)
      // Only the next few cards are drawn. Going on by one card at a time reaches every other one.
      const behind = [...document.querySelectorAll<HTMLElement>('[data-fishball-deck-card]:not([data-fishball-deck-front])')]
        .filter((card) => !card.closest('[inert]') && card.getClientRects().length > 0)
      const next = behind.find((card) => isWanted(keyOf(card))) ?? behind.at(-1)
      if (!next) return
      next.click()
      const before = key
      key = await until(signal, () => { const now = front(); return now !== before && now }, TURN_MS)
    }
  }

  return {
    async open({ id, projectId }) {
      current.abort()
      const { signal } = current = new AbortController()
      try {
        await closeDialogs(signal)
        if (!await openConversation(signal)) return
        if (projectId !== undefined) await openProject(signal, projectId)
        await showCard(signal, id)
      } catch (error) {
        if (!signal.aborted) throw error
      }
    },
    dispose: () => current.abort(),
  }
}
