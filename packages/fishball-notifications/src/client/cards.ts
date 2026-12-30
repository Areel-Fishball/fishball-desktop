/** The parts of fishball-core's page stream this plugin reads, and the text of a notification. No DOM here. */

export interface Question {
  id: string
  question: string
  header?: string
  detail?: string
  options?: { label: string; approve?: boolean }[]
  /** A card that only informs. */
  notice?: boolean
}

/** A card with at least one open question, as the `asks` topic lists it. It names no project. */
export interface Card {
  cardId: string
  questions: Question[]
  context?: string
  /** Who projects the card into core's list. Absent on Fishball's own cards. */
  source?: string
}

/** The `asks` topic. `managerSessionId` is null until Fishball's conversation exists; no card is listed before that. */
export interface AsksFrame { managerSessionId: string | null; cards: Card[] }

export interface Project { id: string; name: string; parent_project_id: string | null }
interface Unit { block?: { hook?: { requestId?: string } } }
interface Task extends Unit {
  project_id: string
  review?: { id: string }
  procedure?: { stages: { steps: (Unit & { review_record?: { id: string } })[] }[] }
}
export interface Board { projects: Project[]; tasks: Task[] }
/** The Task Board's topic. */
export interface BoardFrame { managerSessionId: string | null; board: Board }

/** The Task Board's cards: `fishball-taskboard:review` and `fishball-taskboard:feedback`. */
export const isBoardCard = (card: Card): boolean => card.source?.startsWith('fishball-taskboard:') === true

/** The ids of the cards a task waits for: its own review or question, or one of a step of its procedure. */
const cardsOf = (task: Task): (string | undefined)[] => [
  task.review?.id, task.block?.hook?.requestId,
  ...(task.procedure?.stages.flatMap(({ steps }) => steps.flatMap((step) => [step.review_record?.id, step.block?.hook?.requestId])) ?? []),
]

export const cardsOnBoard = (board: Board): string[] => board.tasks.flatMap(cardsOf).filter((id) => id !== undefined)

/** The project of a Task Board card. One task waits for the card, and every task is in exactly one project. */
export function projectOf(card: Card, board: Board): Project | undefined {
  const task = board.tasks.find((item) => cardsOf(item).includes(card.cardId))
  return task && board.projects.find(({ id }) => id === task.project_id)
}

export type Kind = 'question' | 'approval' | 'notice' | 'review'

/** The kind core's own deck shows for the card's first question. */
export function kindOf(card: Card): Kind {
  const [question] = card.questions
  if (card.source === 'fishball-taskboard:review') return 'review'
  if (question?.notice === true) return 'notice'
  return question?.options?.some(({ approve }) => approve === true) ? 'approval' : 'question'
}

/** The deck's own words for the kinds. */
const LABELS: Record<'en' | 'zh', Record<Kind, string>> = {
  en: { question: 'Question', approval: 'Approval', notice: 'Notice', review: 'Review' },
  zh: { question: '问题', approval: '审批', notice: '通知', review: '复核' },
}

const LIMITS = { project: 40, title: 80, body: 180 }

function shorten(text: string, limit: number): string {
  const characters = [...text]
  return characters.length <= limit ? text : `${characters.slice(0, limit - 1).join('').trimEnd()}…`
}

/** Markdown as one line of plain text. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/^\s*(```|~~~).*$/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|~~|`)(.*?)\1/g, '$2')
    // Control characters, and marks that change the direction of the text around them.
    .replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface Notice { id: string; projectId?: string; title: string; body: string }

/** One notification for one card, however many questions it has. */
export function noticeOf(card: Card, project: Project | undefined, language: string): Notice {
  const words = LABELS[language.startsWith('zh') ? 'zh' : 'en']
  const texts = (values: (string | undefined)[]) => values.map((value) => plainText(value ?? '')).filter((value) => value !== '')
  const [question] = card.questions
  // The deck's title: the first header, else the first question.
  const [title = ''] = texts([...card.questions.map(({ header }) => header), question?.question])
  const body = texts([question?.question, card.context, question?.detail]).find((text) => text !== title) ?? ''
  const heading = `${words[kindOf(card)]}: ${shorten(title, LIMITS.title)}`
  return {
    id: card.cardId,
    ...(project && { projectId: project.id }),
    title: project ? `${shorten(plainText(project.name), LIMITS.project)} · ${heading}` : heading,
    body: shorten(body, LIMITS.body),
  }
}
