import assert from 'node:assert/strict'
import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import { UnknownSessionError, type Adapter, type Block, type Message, type SessionSummary } from '@fishball-desktop/contract'
import { FIXTURE_FILES, FIXTURE_HOME } from '@fishball-desktop/contract/fixtures'
import { createDshAdapter } from '../src/host/adapters/dsh.ts'
import { FrameIndexes, scanFrames, scanTail } from '../src/host/adapters/dsh-frames.ts'
import { unifiedDiff } from '../src/host/adapters/dsh-unified-diff.ts'

type Row = Record<string, unknown>
const KEY = 'dsh:session-33333333-3333-4333-8333-333333333333'
const START = Date.UTC(2026, 0, 5)

const frame = (rows: Row[]) => zstdCompressSync(Buffer.from(rows.map((row) => `${JSON.stringify(row)}\n`).join('')))
const row = (seq: number, type: string, data: Row, extra: Row = {}): Row => ({ type, seq, time: START + seq, data, ...extra })
const header = (id: string, extra: Row = {}): Row => ({ type: 'session', version: 4, id, createdAt: START, cwd: '/work/demo', ...extra })
const user = (seq: number, text: string, source: Row = { kind: 'user' }, extra: Row = {}) =>
  row(seq, 'user/message', { role: 'user', content: [{ type: 'text', text }], source }, extra)
const assistant = (seq: number, ...content: Row[]) =>
  row(seq, 'assistant/message', { message: { role: 'assistant', content, source: { kind: 'model', model: 'sample-dsh' } }, stream: [] })
const call = (id: string, name = 'bash'): Row => ({ type: 'tool-call', id, name, arguments: '{"command":"ls"}' })
const result = (seq: number, id: string, text: string, extra: Row = {}, data: Row = {}) =>
  row(seq, 'tool/result', { message: { role: 'tool', toolCallId: id, content: [{ type: 'text', text }], isError: false }, ...data }, extra)
const say = (text: string): Row => ({ type: 'text', text })

async function tempHome(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'fishball-dsh-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const file = (id: string, slug = '-work-demo') => join(home, '.dsh/sessions', slug, id, 'session.v4.jsonl.zstd')
  return {
    adapter: createDshAdapter({ home }),
    file,
    async write(id: string, ...frames: (Buffer | Row[])[]) {
      await mkdir(dirname(file(id)), { recursive: true })
      await writeFile(file(id), Buffer.concat(frames.map((part) => (Buffer.isBuffer(part) ? part : frame(part)))))
    },
  }
}

async function list(adapter: Adapter): Promise<SessionSummary[]> {
  const sessions: SessionSummary[] = []
  for await (const session of adapter.list()) sessions.push(session)
  return sessions
}

const tools = (messages: Message[]) =>
  messages.flatMap((message) => message.blocks).filter((block): block is Extract<Block, { type: 'tool' }> => block.type === 'tool')

/** Collects followed messages; `until` waits for one, and fails the test through its timeout. */
function watch(t: TestContext, adapter: Adapter, key: string, tail: string) {
  const stop = new AbortController()
  t.after(() => stop.abort())
  const seen: Message[] = []
  const done = (async () => { for await (const message of adapter.follow(key, tail, stop.signal)) seen.push(message) })()
  return {
    seen, stop, done,
    async until(match: (message: Message) => boolean): Promise<Message> {
      for (let tries = 0; tries < 200; tries++) {
        const found = seen.findLast(match)
        if (found) return found
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      throw new Error('no such message was followed')
    },
  }
}

test('the shared fixture is listed and read, despite its malformed line and partial last frame', async () => {
  const adapter = createDshAdapter({ home: FIXTURE_HOME })
  const [session, ...others] = await list(adapter)
  assert.equal(others.length, 0)
  assert.equal(session!.key, KEY)
  assert.equal(session!.title, 'Sample dsh session')
  assert.equal(session!.cwd, '/work/demo')
  assert.equal(session!.model, 'sample-dsh')
  assert.ok(!JSON.stringify(session).includes(FIXTURE_HOME))

  const page = await adapter.read(KEY, { limit: 100 })
  assert.equal(page.before, undefined)
  assert.deepEqual(page.messages.map(({ role }) => role), ['user', 'assistant', 'assistant', 'assistant', 'assistant'])
  assert.equal(page.messages[1]!.blocks[0]!.type, 'thinking')
  assert.deepEqual(tools(page.messages).map(({ name, state }) => [name, state]), [['read', 'ok'], ['edit', 'ok'], ['bash', 'error']])
  assert.match(tools(page.messages)[1]!.diffs![0]!.unified, /^--- a\/work\/demo\/greet\.js\n.*\n@@ -1,3 \+1,3 @@\n.*\n-  return "Hi " \+ name\n\+/)
  assert.doesNotMatch(JSON.stringify(page), /still being written/)
})

test('pages join up without gaps, and a call keeps the result written after the page boundary', async (t) => {
  const { adapter, write } = await tempHome(t)
  const frames: Row[][] = [[header('s')]]
  for (let turn = 0; turn < 10; turn++) {
    const seq = turn * 4
    frames.push([user(seq, `ask ${turn}`), assistant(seq + 1, call(`c${turn}`))], [result(seq + 2, `c${turn}`, `out ${turn}`)], [assistant(seq + 3, say(`answer ${turn}`))])
  }
  await write('s', ...frames)
  const whole = await adapter.read('dsh:s', { limit: 100 })
  assert.equal(whole.messages.length, 30)
  assert.equal(whole.before, undefined)
  for (const limit of [1, 2, 7, 30]) {
    const joined: Message[] = []
    let before: string | undefined
    do {
      const page = await adapter.read('dsh:s', { before, limit })
      assert.ok(page.messages.length > 0 && page.messages.length <= limit)
      joined.unshift(...page.messages)
      before = page.before
    } while (before)
    assert.deepEqual(joined, whole.messages, `limit ${limit}`)
  }
})

test('nested calls follow their parent; injected context and shortened copies are not shown', async (t) => {
  const { adapter, write } = await tempHome(t)
  const nested = (seq: number, id: string, parent: string, type = 'tool/ptc-dispatch', extra: Row = {}) =>
    row(seq, type, { rootCallId: 'root', parentCallId: parent, subCallId: id, name: id, arguments: {}, ...extra })
  const output = { content: [{ type: 'text', text: 'ok' }, { type: 'image' }], isError: false }
  await write('s', [
    header('s'),
    user(0, 'context', { kind: 'runtime-context', form: 'snapshot' }),
    user(1, 'from the coordinator', { kind: 'agent-message', form: 'relay' }),
    user(2, 'job finished', { kind: 'tool-jobs', form: 'notice' }),
    assistant(3, call('root', 'code'), call('other')),
    nested(4, 'n1', 'root', 'tool/ptc-dispatch-start'),
    nested(5, 'n1/a', 'n1', 'tool/ptc-dispatch', output),
    nested(6, 'n1', 'root', 'tool/ptc-dispatch', output),
    nested(7, 'n2', 'root', 'tool/ptc-dispatch', { ...output, isError: true }),
    result(8, 'root', 'full output'),
    result(9, 'root', 'short', { surfaceOp: { op: 'replace', startSeq: 8, endSeq: 8 } }),
    row(10, 'compaction/summary', { summary: 'private' }),
    user(11, 'summary', { kind: 'compact-checkpoint' }, { surfaceOp: { op: 'replace', startSeq: 0, endSeq: 9 } }),
    row(12, 'turn/end', { reason: { kind: 'error', error: { message: 'overloaded' } } }),
  ])
  const { messages } = await adapter.read('dsh:s', { limit: 100 })
  assert.deepEqual(messages.map(({ role, seq }) => [role, seq]), [['user', 1], ['system', 2], ['assistant', 3], ['system', 10], ['system', 12]])
  assert.deepEqual(tools(messages).map(({ callId, state }) => [callId, state]),
    [['root', 'ok'], ['n1', 'ok'], ['n1/a', 'ok'], ['n2', 'error'], ['other', 'error']])
  assert.equal(tools(messages)[0]!.output, 'full output')
  assert.equal(tools(messages)[1]!.output, 'ok\n[image]')
})

test('children link to a parent that exists; titles fall back to the prompt', async (t) => {
  const { adapter, write, file } = await tempHome(t)
  await write('parent', [header('parent'), user(0, '  Fix   the\nbuild ')])
  await write('child', [header('child', { parentSession: 'parent' }), user(0, 'x'), row(1, 'session/title', { title: 'First' }), row(2, 'session/title', { title: 'Renamed' })])
  await write('orphan', [header('orphan', { parentSession: 'deleted' })])
  await write('plugin', [header('plugin'), user(0, 'context', { kind: 'x', form: 'snapshot' }), user(1, 'Watch the build', { kind: 'some-plugin' })])
  await write('damaged', Buffer.from('not zstd at all'))
  await mkdir(dirname(file('empty')), { recursive: true })
  const sessions = Object.fromEntries((await list(adapter)).map((session) => [session.nativeId, session]))
  assert.deepEqual(Object.keys(sessions).sort(), ['child', 'orphan', 'parent', 'plugin'])
  assert.equal(sessions.parent!.title, 'Fix the build')
  assert.equal(sessions.plugin!.title, 'Watch the build')
  assert.equal(sessions.child!.title, 'Renamed')
  assert.equal(sessions.child!.parentKey, sessions.parent!.key)
  assert.equal(sessions.orphan!.parentKey, undefined)
  assert.equal(sessions.orphan!.title, 'Untitled session')
})

test('a large file is listed from its two ends', async (t) => {
  const { adapter, write } = await tempHome(t)
  // Incompressible, so the middle is out of reach of both reads.
  const noise = () => row(3, 'sample/noise', { value: Array.from({ length: 9_000 }, () => Math.random().toString(36)).join('') })
  await write('s', [header('s'), user(0, 'ask')], [row(1, 'session/title', { title: 'Early' }), row(2, 'turn/start', {})], [noise()], [noise()],
    [row(4, 'session/title', { title: 'Late' }), row(5, 'turn/end', { reason: { kind: 'completed' } })])
  const [session] = await list(adapter)
  assert.equal(session!.title, 'Late')
  assert.equal(session!.status, 'idle')
})

test('missing folders give an empty list, and unknown keys are refused', async () => {
  const adapter = createDshAdapter({ home: '/nonexistent-home' })
  assert.deepEqual(await list(adapter), [])
  const fixture = createDshAdapter({ home: FIXTURE_HOME })
  for (const key of ['dsh:missing', 'dsh:', 'dsh:..', `dsh:../-work-demo/${KEY.slice(4)}`, `codex:${KEY.slice(4)}`]) {
    await assert.rejects(fixture.read(key, { limit: 1 }), UnknownSessionError)
  }
})

test('following waits for the partial frame to be completed, and updates the open call', async (t) => {
  const { adapter, write, file } = await tempHome(t)
  await write('s', [header('s')], [user(0, 'ask'), assistant(1, call('c1'))])
  const page = await adapter.read('dsh:s', { limit: 100 })
  assert.equal(tools(page.messages)[0]!.state, 'running')
  const live = watch(t, adapter, 'dsh:s', page.tail)

  const next = frame([result(2, 'c1', 'done'), assistant(3, say('finished'))])
  await appendFile(file('s'), next.subarray(0, 30))
  await new Promise((resolve) => setTimeout(resolve, 1_200))
  assert.deepEqual(live.seen, [], 'nothing is sent for a partial frame')
  await appendFile(file('s'), next.subarray(30))

  await live.until((message) => message.id === '3')
  assert.deepEqual(live.seen.map(({ id }) => id), ['1', '3'], 'the unchanged prompt is not repeated')
  assert.deepEqual([tools(live.seen)[0]!.state, tools(live.seen)[0]!.output], ['ok', 'done'])
  live.stop.abort()
  await live.done
  assert.deepEqual((await adapter.read('dsh:s', { limit: 100 })).messages.slice(1), live.seen)
})

test('following catches up from an old tail, and starts over when the file is replaced', async (t) => {
  const { adapter, write, file } = await tempHome(t)
  await write('s', [header('s'), user(0, 'one')])
  const { tail } = await adapter.read('dsh:s', { limit: 100 })
  await appendFile(file('s'), frame([assistant(1, say('two'))]))
  const live = watch(t, adapter, 'dsh:s', tail)
  await live.until((message) => message.id === '1')
  assert.equal(live.seen.length, 1)
  await rm(file('s'))
  await write('s', [header('s'), user(0, 'replaced')])
  await live.until((message) => JSON.stringify(message).includes('replaced'))
})

test('frames are indexed incrementally and damage is skipped', async (t) => {
  const { file, write } = await tempHome(t)
  const parts = [frame([user(0, 'a')]), frame([user(1, 'b')]), frame([user(2, 'c')])]
  const joined = Buffer.concat(parts)
  for (let cut = 0; cut <= joined.length; cut++) {
    const complete = parts.filter((_, index) => Buffer.concat(parts.slice(0, index + 1)).length <= cut).length
    assert.equal(scanFrames(joined.subarray(0, cut)).frames.length, complete, `cut at ${cut}`)
  }
  assert.equal(scanFrames(Buffer.concat([parts[0]!, Buffer.from('garbage'), parts[1]!])).frames.length, 2)
  assert.equal(scanTail(joined.subarray(5)).length, 2)

  const indexes = new FrameIndexes()
  await write('s', parts[0]!, parts[1]!.subarray(0, 10))
  const first = await indexes.get(file('s'))
  assert.equal(first!.frames.length, 1)
  await appendFile(file('s'), Buffer.concat([parts[1]!.subarray(10), parts[2]!]))
  const second = await indexes.get(file('s'))
  assert.deepEqual(second!.frames, scanFrames(joined).frames)
  assert.equal(second!.frames[0], first!.frames[0], 'the known frame was kept')
  await copyFile(join(FIXTURE_HOME, FIXTURE_FILES.dsh), file('s'))
  assert.deepEqual((await indexes.get(file('s')))!.frames, scanFrames(await readFile(file('s'))).frames)
})

test('unified diffs have correct hunks', () => {
  const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`)
  const changed = lines.with(4, 'five').toSpliced(20, 1)
  const diff = unifiedDiff('/a/b.txt', lines.join('\n'), changed.join('\n'), { startLine: 11 })!
  assert.deepEqual(diff.unified.match(/^@@.*$/gm), ['@@ -12,7 +12,7 @@', '@@ -28,7 +28,6 @@'])
  assert.deepEqual([diff.added, diff.removed], [1, 2])
  assert.equal(unifiedDiff('x', null, 'a\nb\n', { created: true })!.unified, '--- /dev/null\n+++ b/x\n@@ -0,0 +1,2 @@\n+a\n+b\n')
  assert.equal(unifiedDiff('x', 'a\n', '')!.unified, '--- a/x\n+++ b/x\n@@ -1,1 +0,0 @@\n-a\n')
  assert.equal(unifiedDiff('x', 'same', 'same'), undefined)
})
