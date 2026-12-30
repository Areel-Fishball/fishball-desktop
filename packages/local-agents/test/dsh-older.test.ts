/** Sessions that DSH wrote in an older format. What they must show comes from DSH's own migrations, not from our reading of them. */
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { ROUTES, type Adapter, type Message } from '@fishball-desktop/contract'
import { createDshAdapter } from '../src/host/adapters/dsh.ts'
import { createRoutes } from '../src/host/routes.ts'
import { SessionIndex } from '../src/host/session-index.ts'
import { frame, migrated, say, toolCall, V0_FILE, V0_START, v0Rows, v0Session, type Row } from './dsh-v0.ts'
import { listAll, put, readAll, tempHome, textOf } from './helpers.ts'

const ID = 'session-55555555-5555-4555-8555-555555555555'
const KEY = `dsh:${ID}`
const fileOf = (version: number) => (version === 0 ? V0_FILE : `session.v${version}.jsonl.zstd`)

function setup(t: TestContext) {
  const home = tempHome(t)
  const path = (file: string, id = ID) => join(home, '.dsh/sessions/-work-old', id, file)
  return {
    adapter: createDshAdapter({ home }),
    path,
    write: (file: string, frames: readonly (readonly unknown[])[], id = ID) => put(path(file, id), Buffer.concat(frames.map(frame))),
  }
}

/** What a reader sees: everything but the ids and numbers, which differ between formats. */
const shown = (messages: readonly Message[]) => messages.map(({ role, at, blocks }) => ({ role, at, blocks }))

async function until(what: string, condition: () => unknown) {
  for (let tries = 0; tries < 200; tries++, await sleep(25)) if (await condition()) return
  throw new Error(`timed out: ${what}`)
}

test('a v0 session is listed with its title, and shows its messages in order', async (t) => {
  const { adapter, write } = setup(t)
  write(V0_FILE, v0Rows(ID))
  const [session, ...others] = await listAll(adapter)
  assert.equal(others.length, 0)
  const { updatedAt: _updatedAt, ...facts } = session!
  assert.deepEqual(facts, { key: KEY, agent: 'dsh', nativeId: ID, title: 'An old session', cwd: '/work/old', model: 'sample-v0', createdAt: V0_START, status: 'idle' })

  const { messages, before } = await adapter.read(KEY, { limit: 100 })
  assert.equal(before, undefined)
  assert.deepEqual(messages.map((message) => `${message.role}: ${textOf(message)}`), [
    'user: Please look around',
    'system: Mind the build',
    'assistant: Look first.|Looking.|bash:ok|bash:error|read:ok',
    'user: And now?',
    'assistant: All done.',
    'system: Turn failed: overloaded',
  ])
  const [thinking, , first, second, nested] = messages[2]!.blocks
  assert.equal(thinking!.type, 'thinking')
  assert.ok(first?.type === 'tool' && first.output === 'greet.js' && first.diffs?.[0]?.unified.includes('-a\n+b'))
  assert.ok(second?.type === 'tool' && second.output === 'no such file')
  assert.ok(nested?.type === 'tool' && nested.output === 'nested')
})

test('every format up to v4 shows the same, and v0 joins up at any page size', async (t) => {
  const rows = v0Rows(ID)
  const versions = await Promise.all(([0, 1, 2, 3, 4] as const).map(async (version) => {
    const { adapter, write } = setup(t)
    write(fileOf(version), version === 0 ? rows : [migrated(rows.flat(), version)])
    assert.equal((await listAll(adapter))[0]?.title, 'An old session', `v${version}`)
    return { version, adapter, messages: await readAll(adapter, KEY, 100) }
  }))
  const expected = shown(versions.at(-1)!.messages)
  assert.equal(expected.length, 6)
  for (const { version, messages } of versions) assert.deepEqual(shown(messages), expected, `v${version}`)
  for (const limit of [1, 2, 4]) assert.deepEqual(await readAll(versions[0]!.adapter, KEY, limit), versions[0]!.messages, `limit ${limit}`)
})

test('rows from before v0 was released have no message envelope', async (t) => {
  const { adapter, write } = setup(t)
  const s = v0Session(ID)
  const flat = (row: Row, data: Row): Row => ({ ...row, data })
  const [start, chunks, answer, call, result, end] = s.answer(1, [toolCall('c1')], () => s.call(1, 'c1', 'out'))
  const { message: { content, source }, ...rest } = answer!.data
  const [wrapper] = result!.data.message.content
  const rows = [
    s.header, flat(s.turn(1), { turn: 1, trigger: { kind: 'user' } }), start!,
    { ...s.user(''), type: 'steering/message', data: { turn: 1, content: [say('Old prompt')], source: { kind: 'user' } } },
    chunks!, flat(answer!, { ...rest, content, provenance: { provider: source.provider, model: source.model } }),
    call!, flat(result!, { turn: 1, step: 1, callId: 'c1', content: wrapper.content, isError: false }), end!,
    { ...s.row('compact/summary', { summary: [say('private')] }) },
    s.endTurn(1, { kind: 'error', step: 1, message: 'gone' }),
  ]
  write(V0_FILE, [rows])
  const [session] = await listAll(adapter)
  assert.deepEqual([session!.model, session!.title], ['sample-v0', 'Old prompt'])
  assert.deepEqual((await readAll(adapter, KEY, 100)).map(textOf).sort(), ['Conversation compacted.', 'Old prompt', 'Turn failed: gone', 'bash:ok'])
})

test('a cut-off last frame is left out, and shown once it is complete', async (t) => {
  const { adapter, write } = setup(t)
  const rows = v0Rows(ID)
  const file = write(V0_FILE, rows.slice(0, 5))
  const { tail, messages } = await adapter.read(KEY, { limit: 100 })
  const stop = new AbortController()
  t.after(() => stop.abort())
  const seen: Message[] = []
  void (async () => { for await (const message of adapter.follow(KEY, tail, stop.signal)) seen.push(message) })()
  const next = frame(rows[5]!)
  appendFileSync(file, next.subarray(0, 40))
  await sleep(900)
  assert.equal((await adapter.read(KEY, { limit: 100 })).messages.length, messages.length)
  assert.deepEqual(seen, [])
  appendFileSync(file, next.subarray(40))
  await until('the new messages', () => seen.length === 2)
  assert.deepEqual(seen.map(textOf), ['And now?', 'All done.'])
  assert.deepEqual(seen, (await adapter.read(KEY, { limit: 100 })).messages.slice(-2), 'ids are the same both ways')
})

function route(t: TestContext, adapter: Adapter, path: string, query: Record<string, string>) {
  const abort = new AbortController()
  t.after(() => abort.abort())
  return createRoutes(new SessionIndex([adapter])).find((item) => item.path === path)!
    .fetch(new Request(`http://host${path}?${new URLSearchParams(query)}`, { signal: abort.signal }))
}

test('with a v4 file beside it, the session is there once, from v4; one that appears later takes over', async (t) => {
  const { adapter, write } = setup(t)
  const rows = v0Rows(ID)
  write(V0_FILE, rows)
  assert.equal((await listAll(adapter)).length, 1)
  const old = await adapter.read(KEY, { limit: 2 })
  const events = await route(t, adapter, ROUTES.events, { key: KEY, tail: old.tail })
  assert.equal(events.status, 200)

  const s = v0Session(ID)
  write(fileOf(4), [migrated(rows.flat(), 4), [{ ...s.title('Renamed in v4'), seq: 1_000 }]])
  assert.match(await events.text(), /^: connected\n\n$/, 'the open stream ends without sending the session again')
  // The browser then asks with what it has. A refusal makes the viewer load the session anew.
  assert.equal((await route(t, adapter, ROUTES.events, { key: KEY, tail: old.tail })).status, 400)
  assert.equal((await route(t, adapter, ROUTES.messages, { key: KEY, before: old.before! })).status, 400)

  const sessions = await listAll(adapter)
  assert.deepEqual(sessions.map(({ key, title }) => [key, title]), [[KEY, 'Renamed in v4']])
  const fresh = await adapter.read(KEY, { limit: 100 })
  assert.equal(fresh.messages.length, 6)
  const known = new Set(old.messages.map(({ id }) => id))
  assert.ok(fresh.messages.every(({ id }) => !known.has(id)), 'no message can be taken for one of the old file')

  // Both from the start, in a home that is new to the adapter.
  const again = setup(t)
  again.write(V0_FILE, rows)
  again.write(fileOf(4), [migrated(rows.flat(), 4)])
  assert.equal((await listAll(again.adapter)).length, 1)
  assert.deepEqual((await again.adapter.read(KEY, { limit: 100 })).messages, fresh.messages)
})

test('uncompressed, temporary and unknown files are not sessions', async (t) => {
  const { adapter, path } = setup(t)
  for (const file of ['session.jsonl', 'session.v5.jsonl.zstd', 'session.migration.ab12.jsonl.zstd.tmp', 'session.lock']) put(path(file), frame(v0Rows(ID).flat()))
  assert.deepEqual(await listAll(adapter), [])
})
