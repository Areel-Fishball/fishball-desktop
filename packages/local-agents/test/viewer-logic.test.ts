import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Message, MessagePage, SessionSummary } from '@fishball-desktop/contract'
import { ApiError, parseMessage } from '../src/client/api.ts'
import { en, zh } from '../src/client/locales.ts'
import { placePage, SessionList, toTree, type SessionNode } from '../src/client/session-list.ts'
import { clip, dateOf, hideHunkNumbers, inputText, isSafeLink, stripAnsi, summaryOf } from '../src/client/text.ts'
import { addOlder, Transcript, upsert, type TranscriptApi } from '../src/client/transcript.ts'

const message = (id: string, seq: number, text = id): Message => ({ id, seq, role: 'assistant', blocks: [{ type: 'text', text }] })
const session = (key: string, parentKey?: string): SessionSummary =>
  ({ key, agent: 'codex', nativeId: key, title: key, updatedAt: 0, status: 'idle', ...(parentKey ? { parentKey } : {}) })
const ids = (messages: readonly Message[]) => messages.map(({ id }) => id).join()
const until = async (condition: () => boolean) => {
  for (let tries = 0; !condition(); tries++) {
    assert.ok(tries < 400, 'timed out')
    await new Promise((done) => setTimeout(done, 5))
  }
}

class FakeSource {
  readyState = 1
  onopen?: () => void
  onmessage?: (event: { data: string }) => void
  onerror?: () => void
  onfailure?: () => void
  addEventListener(_name: 'failure', listener: () => void) { this.onfailure = listener }
  close() { this.readyState = 2 }
  send(value: Message) { this.onmessage?.({ data: JSON.stringify(value) }) }
}

function fake(read: (before: string | undefined) => MessagePage | Promise<MessagePage>) {
  const sources: FakeSource[] = []
  const tails: string[] = []
  const api: TranscriptApi = {
    read: async (_key, before) => read(before),
    events: (_key, tail) => {
      tails.push(tail)
      sources.push(new FakeSource())
      return sources.at(-1) as unknown as EventSource
    },
  }
  return { transcript: new Transcript('codex:x', api), sources, tails }
}

test('upsert replaces by id and orders by seq', () => {
  const current = [message('a', 1), message('c', 3)]
  const result = upsert(current, [message('c', 3, 'new'), message('d', 4), message('b', 2), message('d', 4, 'last')])
  assert.equal(ids(result), 'a,b,c,d')
  assert.deepEqual(result[2]!.blocks, [{ type: 'text', text: 'new' }])
  assert.deepEqual(result[3]!.blocks, [{ type: 'text', text: 'last' }])
  assert.equal(ids(current), 'a,c', 'the input is untouched')
  assert.equal(ids(upsert(result, [message('d', 0)])), 'd,a,b,c', 'an update can move a message')
})

test('an older page may repeat a message: the copy that starts earlier wins', () => {
  const held = [message('split', 50, 'second half'), message('live', 60, 'updated')]
  const result = addOlder(held, [message('a', 10), message('split', 20, 'whole'), message('live', 60, 'stale')])
  assert.equal(ids(result), 'a,split,live')
  assert.deepEqual(result.slice(1).map(({ blocks }) => blocks[0]), [{ type: 'text', text: 'whole' }, { type: 'text', text: 'updated' }])
})

test('an outdated page token reloads the session, once', async () => {
  let newest: MessagePage = { messages: [message('old', 5)], before: 'token', tail: 't1' }
  const { transcript, tails } = fake((before) => {
    if (before) throw new ApiError('BAD_REQUEST')
    return newest
  })
  transcript.start()
  await until(() => tails.length === 1)
  newest = { messages: [message('new', 3)], before: 'token', tail: 't2' }
  await transcript.loadOlder()
  await until(() => tails.length === 2)
  assert.equal(ids(transcript.getSnapshot().messages), 'new', 'messages that no longer exist are gone')
  await transcript.loadOlder()
  assert.equal(transcript.getSnapshot().older, 'error')
  assert.equal(tails.length, 2, 'no loop')
  transcript.stop()
})

test('a failure event stops the stream until the user retries', async () => {
  const { transcript, sources } = fake(() => ({ messages: [message('a', 1)], tail: 't' }))
  transcript.start()
  await until(() => sources.length === 1)
  sources[0]!.onfailure?.()
  assert.equal(sources[0]!.readyState, 2)
  assert.equal(transcript.getSnapshot().connection, 'failed')
  assert.equal(ids(transcript.getSnapshot().messages), 'a', 'what was read stays')
  transcript.resume()
  await until(() => sources.length === 2)
  sources[1]!.onopen?.()
  assert.equal(transcript.getSnapshot().connection, 'live')
  transcript.stop()
})

test('older pages go in front once, and the start of the session ends paging', async () => {
  const { transcript } = fake((before) => before
    ? { messages: [message('a', 1), message('b', 2)], tail: 't' }
    : { messages: [message('b', 2), message('c', 3)], before: '1', tail: 't' })
  transcript.start()
  await until(() => transcript.getSnapshot().phase === 'ready')
  assert.equal(transcript.getSnapshot().older, 'idle')
  await Promise.all([transcript.loadOlder(), transcript.loadOlder()])
  const state = transcript.getSnapshot()
  assert.equal(ids(state.messages), 'a,b,c')
  assert.equal(state.prepended, true)
  assert.equal(state.older, 'none')
  transcript.stop()
})

test('an older page that arrives after stop is dropped', async () => {
  let release!: (page: MessagePage) => void
  const { transcript } = fake((before) => before
    ? new Promise((done) => { release = done })
    : { messages: [message('b', 2)], before: '1', tail: 't' })
  transcript.start()
  await until(() => transcript.getSnapshot().phase === 'ready')
  const older = transcript.loadOlder()
  await until(() => release !== undefined)
  transcript.stop()
  release({ messages: [message('a', 1)], tail: 't' })
  await older
  assert.equal(ids(transcript.getSnapshot().messages), 'b')
})

test('live messages are merged and bad events are ignored', async () => {
  const { transcript, sources, tails } = fake(() => ({ messages: [message('a', 1)], tail: 'end' }))
  transcript.start()
  await until(() => sources.length === 1)
  assert.deepEqual(tails, ['end'])
  sources[0]!.onmessage?.({ data: '{"half' })
  sources[0]!.onmessage?.({ data: 'null' })
  sources[0]!.send(message('b', 2))
  sources[0]!.send(message('a', 1, 'edited'))
  await until(() => transcript.getSnapshot().messages.length === 2)
  assert.deepEqual(transcript.getSnapshot().messages[0]!.blocks, [{ type: 'text', text: 'edited' }])
  transcript.stop()
  assert.equal(sources[0]!.readyState, 2, 'the stream is closed')
})

test('a stream the host refuses is reopened from a fresh page', async () => {
  let page: MessagePage = { messages: [message('a', 1), message('b', 2)], tail: 't1' }
  const { transcript, sources, tails } = fake(() => page)
  transcript.start()
  await until(() => sources.length === 1)
  page = { messages: [message('b', 2, 'edited'), message('c', 3)], before: '1', tail: 't2' }
  sources[0]!.readyState = 2
  sources[0]!.onerror?.()
  assert.equal(transcript.getSnapshot().connection, 'retrying')
  await until(() => sources.length === 2)
  sources[1]!.onopen?.()
  assert.equal(ids(transcript.getSnapshot().messages), 'a,b,c')
  assert.equal(transcript.getSnapshot().connection, 'live')
  assert.deepEqual(tails, ['t1', 't2'])

  // Nothing in common with what is shown: merging would hide a gap.
  page = { messages: [message('y', 90), message('z', 91)], before: '89', tail: 't3' }
  sources[1]!.readyState = 2
  sources[1]!.onerror?.()
  await until(() => sources.length === 3)
  assert.equal(ids(transcript.getSnapshot().messages), 'y,z')
  assert.equal(transcript.getSnapshot().older, 'idle')
  transcript.stop()
})

test('a missing session and a failed request are told apart', async () => {
  for (const [code, phase] of [['NOT_FOUND', 'missing'], ['INTERNAL', 'error']] as const) {
    const { transcript } = fake(() => { throw new ApiError(code) })
    transcript.start()
    await until(() => transcript.getSnapshot().phase === phase)
  }
})

test('subagents nest, and no session is lost to a missing parent or a loop', () => {
  const show = (nodes: SessionNode[]): string => nodes.map(({ session: { key }, children }) => key + (children.length ? `(${show(children)})` : '')).join()
  assert.equal(show(toTree([session('kid', 'top'), session('top'), session('grandkid', 'kid'), session('orphan', 'gone')])), 'top(kid(grandkid)),orphan')
  assert.equal(show(toTree([session('self', 'self'), session('a', 'b'), session('b', 'a')])), 'self,a,b')
  assert.equal(show(toTree([session('x', 'a'), session('a', 'b'), session('b', 'a')])).split(/\W/).filter(Boolean).sort().join(), 'a,b,x')
})

/** A host with pages of two rows, like the real one: a cursor names the last row sent. */
function pagedHost(rows: SessionSummary[]) {
  return async ({ cursor }: { cursor?: string | undefined }) => {
    const sorted = [...rows].sort((a, b) => b.updatedAt - a.updatedAt)
    const left = cursor ? sorted.filter(({ updatedAt }) => updatedAt < Number(cursor)) : sorted
    const sessions = left.slice(0, 2)
    return { sessions, ...(left.length > 2 ? { cursor: String(sessions[1]!.updatedAt) } : {}) }
  }
}
const at = (key: string, updatedAt: number): SessionSummary => ({ ...session(key), updatedAt })
const keysOf = (rows: readonly SessionSummary[]) => rows.map(({ key }) => key).join()

test('the list ignores the answer to an earlier query', async () => {
  const waiting: (() => void)[] = []
  const list = new SessionList(async ({ q }) => {
    if (q === 'slow') await new Promise<void>((done) => waiting.push(done))
    return { sessions: [session(q ?? 'all')] }
  })
  const slow = list.search({ q: 'slow' })
  await list.search({})
  for (const done of waiting) done()
  await slow
  assert.equal(keysOf(list.getSnapshot().sessions), 'all')
  list.stop()
})

test('a page replaces only the rows it covers', () => {
  const rows = [at('a', 90), at('b', 80), at('c', 70), at('d', 60)]
  assert.equal(keysOf(placePage(rows, { sessions: [at('d', 95), at('a', 90)], cursor: 'x' })), 'd,a,b,c')
  assert.equal(keysOf(placePage(rows, { sessions: [at('n', 75), at('c', 70)], cursor: 'x' }, rows[0])), 'a,n,c,d', 'b is gone')
  assert.equal(keysOf(placePage(rows, { sessions: [at('a', 90)] })), 'a', 'a last page has nothing after it')
})

test('refreshing finds late sessions in every loaded page and keeps those pages', async () => {
  const rows = [at('a', 90), at('b', 80), at('c', 70), at('d', 60), at('e', 50), at('f', 40)]
  const list = new SessionList(pagedHost(rows))
  await list.search({})
  await list.loadMore()
  assert.equal(keysOf(list.getSnapshot().sessions), 'a,b,c,d')
  rows.push(at('late', 65), at('top', 99))
  rows.splice(rows.findIndex(({ key }) => key === 'b'), 1)
  for (let round = 0; round < 3; round++) await list.refresh()
  assert.equal(keysOf(list.getSnapshot().sessions), 'top,a,c,late,d,e', 'the last refreshed page may reach past the end')
  while (list.getSnapshot().more === 'idle') await list.loadMore()
  assert.equal(keysOf(list.getSnapshot().sessions), 'top,a,c,late,d,e,f')
  rows.push(at('g', 30))
  for (let round = 0; round < 5; round++) await list.refresh()
  while (list.getSnapshot().more === 'idle') await list.loadMore()
  assert.equal(keysOf(list.getSnapshot().sessions), 'top,a,c,late,d,e,f,g', 'a list that seemed complete can grow')
  list.stop()
})

test('text helpers', () => {
  assert.equal(stripAnsi('\u001b[31mred\u001b[0m \u001b]8;;http://evil.test\u0007link\u001b]8;;\u0007'), 'red link')
  assert.equal(clip('short\n'), 'short\n')
  assert.equal(clip('x\n'.repeat(5_000)).split('\n').length, 400)
  assert.equal(clip('x'.repeat(50_000)).length, 20_000)
  assert.equal(summaryOf({ command: ['npm', 'test'] }), 'npm test')
  assert.equal(summaryOf({ file_path: '/a\nb' }), '/a b')
  assert.equal(summaryOf({ Path: '/a' }), '/a')
  assert.equal(summaryOf(null), '')
  assert.deepEqual(inputText({ cmd: 'ls' }), { code: 'ls', lang: 'bash' })
  assert.deepEqual(inputText({ a: 1 }), { code: '{\n  "a": 1\n}', lang: 'json' })
  assert.equal(inputText(undefined), undefined)
  assert.equal(parseMessage('{"id":1}'), undefined)
  assert.equal(hideHunkNumbers('@@ -1,2 +3 @@ f()\n+@@ -1 +1 @@'), '@@ ⋯ @@ f()\n+@@ -1 +1 @@')
  assert.equal(dateOf(1e20), undefined)
  assert.equal(dateOf(0)?.getTime(), 0)
  for (const href of ['https://a.test', 'mailto:a@b.test']) assert.ok(isSafeLink(href))
  for (const href of ['file:///etc/passwd', 'vscode://x', 'javascript:alert(1)', '/api', '']) assert.ok(!isSafeLink(href), href)
})

test('both languages have the same placeholders', () => {
  const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join()
  for (const key of Object.keys(en) as (keyof typeof en)[]) assert.equal(placeholders(zh[key]), placeholders(en[key]), key)
})
