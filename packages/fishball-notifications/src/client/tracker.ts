/** Decides which cards are new. Every frame of the page stream is a complete list, so a missed frame loses nothing. */
import { cardsOnBoard, isBoardCard, projectOf, type AsksFrame, type Board, type BoardFrame, type Card, type Project } from './cards.ts'

/** What a page hands to the next one when it is reloaded. */
export interface Memory { known: string[]; own: boolean; board: boolean }

export interface Tracker {
  asks(frame: unknown): void
  board(frame: unknown): void
  readonly managerSessionId: string | undefined
  readonly currentBoard: Board | undefined
  isOpen(cardId: string): boolean
  memory(): Memory
  dispose(): void
}

/** A Task Board card and the board that names its project arrive as two messages. */
const PROJECT_WAIT_MS = 3_000

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/**
 * @param onNew called once for each card that was not there before
 * @param memory from the page before a reload; without it, the cards of the first complete state are not new
 */
export function createTracker(onNew: (card: Card, project: Project | undefined) => void, memory?: Memory): Tracker {
  const known = new Set(memory?.known)
  /** Whether the first complete state was seen, for Fishball's own cards and for the Task Board's. */
  const seeded = { own: memory?.own ?? false, board: memory?.board ?? false }
  const waiting = new Map<string, ReturnType<typeof setTimeout>>()
  let asks: (AsksFrame & { managerSessionId: string }) | undefined
  let board: Board | undefined

  const isOpen = (cardId: string) => asks?.cards.some((card) => card.cardId === cardId) === true

  function announce(card: Card, project?: Project): void {
    clearTimeout(waiting.get(card.cardId))
    waiting.delete(card.cardId)
    known.add(card.cardId)
    onNew(card, project)
  }

  function review(): void {
    if (!asks) return
    for (const [cardId, timer] of waiting) if (!isOpen(cardId)) { clearTimeout(timer); waiting.delete(cardId) }
    for (const card of asks.cards) {
      if (known.has(card.cardId)) continue
      const fromBoard = isBoardCard(card)
      if (!seeded[fromBoard ? 'board' : 'own']) {
        // The board joins the stream after its cards. Until it has, they may all be old.
        if (!fromBoard || board) known.add(card.cardId)
        continue
      }
      const project = fromBoard && board ? projectOf(card, board) : undefined
      if (!fromBoard || project) announce(card, project)
      else if (!waiting.has(card.cardId)) waiting.set(card.cardId, setTimeout(announce, PROJECT_WAIT_MS, card))
    }
    seeded.own = true
    if (board) seeded.board = true
  }

  return {
    asks(frame) {
      if (!isRecord(frame) || !Array.isArray(frame.cards) || typeof frame.managerSessionId !== 'string') return
      const cards = (frame.cards as Card[]).filter((card) => typeof card?.cardId === 'string' && Array.isArray(card.questions) && card.questions.length > 0)
      asks = { managerSessionId: frame.managerSessionId, cards }
      review()
    },
    board(frame) {
      const next = isRecord(frame) ? (frame as unknown as BoardFrame) : undefined
      if (typeof next?.managerSessionId !== 'string' || !Array.isArray(next.board?.tasks) || !Array.isArray(next.board.projects)) return
      board = next.board
      // Also those that core has not listed yet.
      if (!seeded.board) for (const id of cardsOnBoard(board)) known.add(id)
      review()
    },
    get managerSessionId() { return asks?.managerSessionId },
    get currentBoard() { return board },
    isOpen,
    memory: () => ({ known: [...known], ...seeded }),
    dispose() {
      for (const timer of waiting.values()) clearTimeout(timer)
      waiting.clear()
      asks = undefined
    },
  }
}
