import assert from 'node:assert/strict'
import { appendFileSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { zstdCompressSync } from 'node:zlib'
import { ROUTES, UnknownSessionError, type Adapter, type Message } from '@fishball-desktop/contract'
import { createClaudeCodeAdapter } from '../src/host/adapters/claude-code.ts'
import { createCodexAdapter } from '../src/host/adapters/codex.ts'
import { createRoutes } from '../src/host/routes.ts'
import { SessionIndex } from '../src/host/session-index.ts'
import { append, lines, listAll, prompt, put, result, say, tempHome, textOf, use } from './helpers.ts'

const DEADLINE_MS = 5_000

function openStream(adapter: Adapter, key: string, tail: string, signal?: AbortSignal): Promise<Response> {
  const route = createRoutes(new SessionIndex([adapter])).find(({ path }) => path === ROUTES.events)!
  return route.fetch(new Request(`http://host${ROUTES.events}?${new URLSearchParams({ key, tail })}`, { signal }))
}

/** A viewer: keeps messages by id, as the contract asks, and notes every event. */
async function connect(t: TestContext, adapter: Adapter, key: string, tail: string) {
  const abort = new AbortController()
  t.after(() => abort.abort())
  const response = await openStream(adapter, key, tail, abort.signal)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/event-stream')
  const events: Message[] = []
  const ended = (async () => {
    let buffer = ''
    for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
      buffer += chunk
      const blocks = buffer.split('\n\n')
      buffer = blocks.pop()!
      for (const block of blocks) if (block.startsWith('data: ')) events.push(JSON.parse(block.slice(6)))
    }
  })()
  const shown = () => [...new Map(events.map((message) => [message.id, textOf(message)])).values()]
  return {
    events, shown, ended, abort,
    async until(expected: string[]) {
      for (const end = Date.now() + DEADLINE_MS; Date.now() < end; await sleep(20)) if (JSON.stringify(shown()) === JSON.stringify(expected)) return
      assert.deepEqual(shown(), expected)
    },
  }
}

async function claudeSession(t: TestContext, ...rows: unknown[]) {
  const home = tempHome(t)
  const file = put(join(home, '.claude/projects/demo/s.jsonl'), lines(...rows))
  const adapter = createClaudeCodeAdapter({ home })
  const { key } = (await listAll(adapter))[0]!
  const { tail } = await adapter.read(key, { limit: 100 })
  return { file, adapter, key, tail }
}

test('an appended message arrives, once its line is complete', async (t) => {
  const { file, adapter, key, tail } = await claudeSession(t, prompt('p1'))
  const viewer = await connect(t, adapter, key, tail)
  append(file, prompt('p2'))
  await viewer.until(['p2'])
  const row = lines(prompt('p3', 'naïve 鱼'))
  const bytes = Buffer.from(row)
  const middle = bytes.indexOf('鱼') + 1
  appendFileSync(file, bytes.subarray(0, middle))
  await sleep(900)
  assert.deepEqual(viewer.shown(), ['p2'])
  appendFileSync(file, bytes.subarray(middle))
  await viewer.until(['p2', 'naïve 鱼'])
  assert.equal(viewer.events.length, 2)
})

test('a message already shown is sent again, whole, when it grows', async (t) => {
  const { file, adapter, key, tail } = await claudeSession(t, prompt('p1'), say('a1', 'm1', { type: 'text', text: 'start' }))
  const viewer = await connect(t, adapter, key, tail)
  append(file, say('a2', 'm1', use('t1')))
  await viewer.until(['start|Read:running'])
  append(file, result('r1', 't1'))
  await viewer.until(['start|Read:ok'])
})

test('reconnecting from an old token misses nothing and repeats only by id', async (t) => {
  const { file, adapter, key, tail } = await claudeSession(t, prompt('p1'))
  const first = await connect(t, adapter, key, tail)
  append(file, prompt('p2'), say('a1', 'm1', use('t1')))
  await first.until(['p2', 'Read:running'])
  first.abort.abort()
  await first.ended
  append(file, result('r1', 't1'), ...Array.from({ length: 300 }, (_, n) => prompt(`more${n}`)))
  const second = await connect(t, adapter, key, tail)
  await second.until(['p2', 'Read:ok', ...Array.from({ length: 300 }, (_, n) => `more${n}`)])
  assert.equal(new Set(second.events.map(({ id }) => id)).size, second.events.length)
})

test('truncation and replacement start over with the new content', async (t) => {
  const { file, adapter, key, tail } = await claudeSession(t, prompt('p1'), prompt('p2'), prompt('p3'))
  const viewer = await connect(t, adapter, key, tail)
  truncateSync(file, 0)
  await sleep(500)
  append(file, prompt('t1'))
  await viewer.until(['t1'])

  // Replaced by a longer file, with a moment in which there is none.
  rmSync(file)
  await sleep(500)
  writeFileSync(`${file}.tmp`, lines(...Array.from({ length: 20 }, (_, n) => prompt(`n${n}`))))
  renameSync(`${file}.tmp`, file)
  const replaced = ['t1', ...Array.from({ length: 20 }, (_, n) => `n${n}`)]
  await viewer.until(replaced)
  append(file, prompt('last'))
  await viewer.until([...replaced, 'last'])
})

test('a rewrite that keeps the content before the token sends only what is new', async (t) => {
  const kept = [prompt('p1'), prompt('p2')]
  const { file, adapter, key, tail } = await claudeSession(t, ...kept)
  const viewer = await connect(t, adapter, key, tail)
  writeFileSync(`${file}.tmp`, lines(...kept, prompt('p3')))
  renameSync(`${file}.tmp`, file)
  await viewer.until(['p3'])
  assert.equal(viewer.events.length, 1)
})

test('codex: following goes on when the file is compressed, and encodings are not mixed', async (t) => {
  const home = tempHome(t)
  const id = '22222222-2222-4222-8222-222222222222'
  const file = join(home, `.codex/sessions/2026/01/05/rollout-2026-01-05T09-00-00-${id}.jsonl`)
  const both = (ordinal: number, text: string) => [
    { timestamp: '2026-01-05T09:00:00Z', ordinal, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } },
    { timestamp: '2026-01-05T09:00:00Z', ordinal: ordinal + 1, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: `i${ordinal}`, content: [{ type: 'Text', text }] } } },
  ]
  const meta = { timestamp: '2026-01-05T09:00:00Z', ordinal: 0, type: 'session_meta', payload: { id, history_mode: 'paginated' } }
  const old = both(1, 'one')
  put(file, lines(meta))
  const adapter = createCodexAdapter({ home })
  const { tail } = await adapter.read(`codex:${id}`, { limit: 100 })
  const viewer = await connect(t, adapter, `codex:${id}`, tail)
  append(file, old[0])
  await sleep(500)
  append(file, old[1])
  await viewer.until(['one'])
  put(`${file}.zst`, zstdCompressSync(Buffer.from(lines(meta, ...old, ...both(3, 'two')))))
  rmSync(file)
  await viewer.until(['one', 'two'])
  assert.equal(viewer.events.length, 2)
})

/** Reports when its cleanup has run. */
function watched(follow: Adapter['follow']): { adapter: Adapter; state: { open: number } } {
  const state = { open: 0 }
  const adapter: Adapter = {
    kind: 'codex', roots: () => [], async *list() {}, read: () => Promise.reject(new UnknownSessionError()),
    async *follow(...args) {
      state.open++
      try { yield* follow(...args) } finally { state.open-- }
    },
  }
  return { adapter, state }
}

test('a disconnect, or a cancelled reader, stops the adapter', async (t) => {
  const real = await claudeSession(t, prompt('p1'))
  const { adapter, state } = watched((_key, tail, signal) => real.adapter.follow(real.key, tail, signal))
  const viewer = await connect(t, adapter, 'codex:x', real.tail)
  assert.equal(state.open, 1)
  viewer.abort.abort()
  await viewer.ended
  await sleep(50)
  assert.equal(state.open, 0)

  const response = await openStream(adapter, 'codex:x', real.tail)
  assert.equal(state.open, 1)
  await response.body!.cancel()
  await sleep(50)
  assert.equal(state.open, 0)

  const gone = await openStream(adapter, 'codex:x', real.tail, AbortSignal.abort())
  await gone.text()
  await sleep(50)
  assert.equal(state.open, 0)
})

test('bad keys and tokens are refused, and a late failure says nothing about itself', async (t) => {
  const { adapter, key, tail } = await claudeSession(t, prompt('p1'))
  assert.equal((await openStream(adapter, 'claude-code:missing', tail)).status, 404)
  assert.equal((await openStream(adapter, 'other:x', tail)).status, 404)
  assert.equal((await openStream(adapter, key, '')).status, 400)
  assert.equal((await openStream(adapter, key, 'nonsense')).status, 400)
  const { adapter: failing } = watched(async function* () {
    await sleep(200)
    throw new Error('/secret/path')
  })
  assert.equal(await (await openStream(failing, 'codex:x', 'x')).text(), ': connected\n\nevent: failure\ndata: {"code":"INTERNAL"}\n\n')
})
