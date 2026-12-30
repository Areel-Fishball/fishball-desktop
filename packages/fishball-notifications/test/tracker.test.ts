import assert from 'node:assert/strict'
import { test } from 'node:test'
import { kindOf, noticeOf, plainText, type Board, type Card } from '../src/client/cards.ts'
import { pathTo } from '../src/client/open.ts'
import { createTracker, type Memory } from '../src/client/tracker.ts'

const card = (cardId: string, more: Partial<Card> = {}): Card => ({ cardId, questions: [{ id: 'q', question: `About ${cardId}` }], ...more })
const review = (cardId: string) => card(cardId, { source: 'fishball-taskboard:review' })
const asks = (...cards: Card[]) => ({ managerSessionId: 'manager', cards })
const projects = [{ id: 'top', name: 'Top', parent_project_id: null }, { id: 'sub', name: 'Sub', parent_project_id: 'top' }]
const board = (...tasks: Board['tasks']) => ({ managerSessionId: 'manager', board: { projects, tasks } })
const reviewed = (id: string) => ({ project_id: 'sub', review: { id } })

function start(memory?: Memory) {
  const news: string[] = []
  const tracker = createTracker((item, project) => news.push(project ? `${item.cardId}@${project.id}` : item.cardId), memory)
  return { news, tracker }
}

test('cards of the first complete state are old, and a card is new once', () => {
  const { news, tracker } = start()
  tracker.asks({ managerSessionId: null, cards: [] })
  tracker.asks(asks(card('old')))
  assert.deepEqual(news, [])
  tracker.asks(asks(card('old'), card('new')))
  // Heartbeats, a changed card, one that goes, and one that comes back.
  tracker.asks(asks(card('old'), card('new')))
  tracker.asks(asks(card('old', { context: 'changed' }), card('new', { questions: [{ id: 'q2', question: 'Left' }] })))
  tracker.asks(asks())
  tracker.asks(asks(card('old'), card('new')))
  assert.deepEqual(news, ['new'])
})

test('malformed frames are ignored', () => {
  const { news, tracker } = start()
  tracker.asks(asks())
  for (const frame of [undefined, null, 'x', {}, { managerSessionId: 'manager' }, { managerSessionId: 'manager', cards: [null, {}, { cardId: 'x' }, { cardId: 'y', questions: [] }] }]) tracker.asks(frame)
  for (const frame of [undefined, {}, { managerSessionId: 'manager', board: {} }]) tracker.board(frame)
  assert.deepEqual(news, [])
})

test('Task Board cards at startup are old in either order of the two topics', () => {
  const listed = () => asks(review('r1'))
  const named = () => board(reviewed('r1'))
  for (const order of ['asks', 'board']) {
    const { news, tracker } = start()
    if (order === 'board') tracker.board(named())
    // Core's list starts without them.
    tracker.asks(asks())
    tracker.asks(listed())
    if (order === 'asks') tracker.board(named())
    assert.deepEqual(news, [], order)
    tracker.board(board(reviewed('r1'), reviewed('r2')))
    tracker.asks(asks(review('r1'), review('r2')))
    assert.deepEqual(news, ['r2@sub'], order)
  }
})

test('a new Task Board card waits for the board that names its project', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { news, tracker } = start()
  tracker.board(board())
  tracker.asks(asks())
  tracker.asks(asks(review('r1')))
  assert.deepEqual(news, [])
  tracker.board(board(reviewed('r1')))
  assert.deepEqual(news, ['r1@sub'])
  // One that no task names is shown without a project, never with a guess.
  tracker.asks(asks(review('r1'), review('r2')))
  t.mock.timers.tick(3_000)
  assert.deepEqual(news, ['r1@sub', 'r2'])
  // Withdrawn, or the plugin switched off, while it waits.
  tracker.asks(asks(review('r3')))
  tracker.asks(asks())
  tracker.asks(asks(review('r4')))
  tracker.dispose()
  t.mock.timers.tick(10_000)
  assert.deepEqual(news, ['r1@sub', 'r2'])
})

test('after a reload only a card filed meanwhile is new', () => {
  const before = start()
  before.tracker.asks(asks(card('old')))
  before.tracker.board(board())
  const { news, tracker } = start(before.tracker.memory())
  tracker.asks(asks(card('old'), card('meanwhile')))
  assert.deepEqual(news, ['meanwhile'])
})

test('the project comes from the task that waits for the card, or from its step', () => {
  const { news, tracker } = start()
  tracker.board(board())
  tracker.asks(asks())
  tracker.board(board(
    { project_id: 'top', block: { hook: { requestId: 'f1' } } },
    { project_id: 'sub', procedure: { stages: [{ steps: [{ review_record: { id: 's1' } }, { block: { hook: { requestId: 's2' } } }] }] } },
  ))
  const feedback = (id: string) => card(id, { source: 'fishball-taskboard:feedback' })
  tracker.asks(asks(feedback('f1'), review('s1'), feedback('s2')))
  assert.deepEqual(news, ['f1@top', 's1@sub', 's2@sub'])
})

test('a project is opened through its ancestors', () => {
  assert.deepEqual(pathTo(projects, 'sub'), ['top', 'sub'])
  assert.deepEqual(pathTo(projects, 'gone'), [])
  assert.deepEqual(pathTo([{ id: 'a', name: 'A', parent_project_id: 'b' }, { id: 'b', name: 'B', parent_project_id: 'a' }], 'a'), ['b', 'a'], 'a loop ends')
})

test('the text names kind, title and project in the app language', () => {
  const question = { id: 'q', question: 'May it **run**?', header: 'Deploy', options: [{ label: 'Yes', approve: true }] }
  assert.deepEqual(noticeOf(card('a', { questions: [question] }), projects[1], 'en-US'), { id: 'a', projectId: 'sub', title: 'Sub · Approval: Deploy', body: 'May it run?' })
  assert.deepEqual(noticeOf(card('a', { questions: [question] }), undefined, 'zh-CN'), { id: 'a', title: '审批: Deploy', body: 'May it run?' })
  assert.equal(kindOf(card('n', { questions: [{ id: 'n', question: 'News', notice: true }] })), 'notice')
  assert.equal(kindOf(review('r')), 'review')
  assert.equal(kindOf(card('q')), 'question')
})

test('the text is plain, short and within what the shell accepts', () => {
  assert.equal(plainText('# Title\n- a [link](https://x.test) and ![picture](a.png)\n```js\n`code` \u202e<b>x</b>'), 'Title a link and picture code x')
  const long = '😀'.repeat(500)
  const notice = noticeOf(card('a', { questions: [{ id: 'q', question: `${long}!`, header: long }] }), { ...projects[0]!, name: long }, 'en')
  assert.ok(notice.title.length <= 300 && notice.body.length <= 400, `${notice.title.length} ${notice.body.length}`)
})
