import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { UnknownSessionError, type Adapter, type Block, type Message, type SessionSummary } from '@fishball-desktop/contract'
import { FIXTURE_HOME } from '@fishball-desktop/contract/fixtures'
import { createAntigravityAdapter } from '../src/host/adapters/antigravity.ts'
import { buildMessages } from '../src/host/adapters/antigravity-transcript.ts'

type Row = Record<string, unknown>
const row = (step_index: number, type: string, extra: Row = {}): Row =>
  ({ step_index, source: 'MODEL', type, status: 'DONE', created_at: new Date(Date.UTC(2026, 0, 5) + step_index * 1000).toISOString(), ...extra })
const ask = (step: number, text: string, extra: Row = {}) => row(step, 'USER_INPUT', { content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nhidden\n</ADDITIONAL_METADATA>`, ...extra })
const plan = (step: number, ...names: string[]) => row(step, 'PLANNER_RESPONSE', { model: 'sample', tool_calls: names.map((name) => ({ name, args: {} })) })
const output = (step: number, content: string, extra: Row = {}) => row(step, 'GENERIC', { content: `Created At: x\nCompleted At: y\nCreated At: x\nCompleted At: y\n${content}`, ...extra })
const jsonl = (rows: Row[]) => rows.map((value) => `${JSON.stringify(value)}\n`).join('')

const tools = (messages: Message[]) =>
  messages.flatMap((message) => message.blocks).filter((block): block is Extract<Block, { type: 'tool' }> => block.type === 'tool')

async function tempHome(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'fishball-antigravity-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const file = join(home, '.gemini/antigravity-cli/brain/s/.system_generated/logs/transcript_full.jsonl')
  await mkdir(dirname(file), { recursive: true })
  return { adapter: createAntigravityAdapter({ home }), file }
}

async function collect(adapter: Adapter): Promise<SessionSummary[]> {
  const sessions: SessionSummary[] = []
  for await (const session of adapter.list()) sessions.push(session)
  return sessions
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 200 && !check(); tries++) await new Promise((resolve) => setTimeout(resolve, 25))
  assert.ok(check(), 'timed out')
}

function watch(t: TestContext, adapter: Adapter, tail: string): Message[] {
  const stop = new AbortController()
  t.after(() => stop.abort())
  const seen: Message[] = []
  void (async () => { for await (const message of adapter.follow('antigravity:cli.s', tail, stop.signal)) seen.push(message) })()
  return seen
}

test('the shared fixture is listed and read', async () => {
  const adapter = createAntigravityAdapter({ home: FIXTURE_HOME })
  const [session, ...others] = await collect(adapter)
  assert.equal(others.length, 0)
  assert.equal(session!.title, 'Make the greeting friendlier.')
  assert.equal(session!.model, 'sample-antigravity')
  assert.equal(session!.status, 'idle')

  const page = await adapter.read(session!.key, { limit: 100 })
  assert.deepEqual(page.messages.map(({ role }) => role), ['user', 'assistant', 'assistant', 'assistant', 'assistant'])
  assert.equal(page.messages[1]!.blocks[0]!.type, 'thinking')
  assert.deepEqual(tools(page.messages).map(({ name, state }) => [name, state]), [['view_file', 'ok'], ['edit_file', 'ok'], ['run_command', 'error']])
  assert.equal(tools(page.messages)[2]!.output, 'missing script: test')
  assert.equal(tools(page.messages)[1]!.diffs, undefined, 'the output does not confirm where the edit was made')

  const last = await adapter.read(session!.key, { limit: 2 })
  const rest = await adapter.read(session!.key, { limit: 100, before: last.before })
  assert.deepEqual([...rest.messages, ...last.messages], page.messages)
  assert.equal(rest.before, undefined)
})

test('missing folders give an empty list, and unknown keys are refused', async () => {
  assert.deepEqual(await collect(createAntigravityAdapter({ home: '/nonexistent-home' })), [])
  const adapter = createAntigravityAdapter({ home: FIXTURE_HOME })
  for (const key of ['antigravity:app.missing', 'antigravity:app...', 'antigravity:cli.44444444-4444-4444-8444-444444444444']) {
    await assert.rejects(adapter.read(key, { limit: 1 }), UnknownSessionError)
  }
})

test('every status maps to a tool state', () => {
  const states = ['RUNNING', 'DONE', 'ERROR', 'CANCELED', 'INVALID'].map((status) =>
    tools(buildMessages([plan(1, 'a'), output(2, 'x', { status })]))[0]!.state)
  assert.deepEqual(states, ['running', 'ok', 'error', 'error', 'error'])
  assert.equal(tools(buildMessages([plan(1, 'a'), output(2, 'x', { exit_code: 1 })]))[0]!.state, 'error')
  assert.equal(tools(buildMessages([plan(1, 'a')]))[0]!.state, 'running')
  assert.equal(tools(buildMessages([plan(1, 'a'), plan(2)]))[0]!.state, 'error')
})

test('outputs go to their calls, also when they arrive out of order', () => {
  const rows = [ask(0, 'go'), plan(1, 'a', 'b'), output(3, 'second'), row(4, 'SAMPLE_FUTURE_RECORD')]
  assert.deepEqual(tools(buildMessages(rows)).map((tool) => tool.output), [undefined, 'second'])
  assert.deepEqual(tools(buildMessages([...rows, output(2, 'first')])).map((tool) => tool.output), ['first', 'second'])
})

test('a later row for a step replaces it, and a new prompt on a used step rewinds', () => {
  const rows = [ask(0, 'go'), plan(1, 'a'), output(2, 'waiting', { status: 'RUNNING' }), output(2, 'ready')]
  assert.deepEqual(tools(buildMessages(rows)).map(({ state, output }) => [state, output]), [['ok', 'ready']])
  const rewound = buildMessages([...rows, plan(3), ask(1, 'instead', { created_at: '2026-01-06T00:00:00Z' })])
  assert.deepEqual(rewound.map(({ id, role }) => [id, role]), [['0', 'user'], ['1', 'user']])
  assert.deepEqual(rewound[1]!.blocks, [{ type: 'text', text: 'instead' }])
})

test('a background command is settled by the message that reports its end', () => {
  const envelope = (text: string) => `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n${text}\n</SYSTEM_MESSAGE>`
  const start = [plan(1, 'run_command'), output(2, 'Tool is running as a background task with task id: t-1', { status: 'RUNNING' }), plan(3)]
  const end = (text: string) => row(4, 'SYSTEM_MESSAGE', { content: envelope(`[Message] sender=x priority=y content=Task id "t-1" ${text}`) })
  const state = (rows: Row[]) => tools(buildMessages(rows))[0]!.state
  assert.equal(state(start), 'running')
  assert.equal(state([...start, end('finished with result:\nCommand exited with code 0.')]), 'ok')
  assert.equal(state([...start, end('finished with result:\nCommand exited with code 2.')]), 'error')
  assert.equal(state([...start, end('was canceled with result:\n')]), 'error')
})

test('edits become diffs only when the output confirms them', () => {
  const diffs = (name: string, args: Row, content: string) =>
    tools(buildMessages([row(1, 'PLANNER_RESPONSE', { tool_calls: [{ name, args }] }), output(2, content)]))[0]!.diffs
  const edit = { Path: '/work/a.js', Target: 'one\ntwo', Replacement: 'one\n2\n3' }
  assert.equal(diffs('edit_file', edit, 'Made 1 replacement in /work/a.js starting at line 7 (+2/-1 lines).')![0]!.unified,
    '--- a/work/a.js\n+++ b/work/a.js\n@@ -7,2 +7,3 @@\n one\n-two\n+2\n+3\n')
  assert.equal(diffs('edit_file', edit, 'Made 1 replacement in /work/a.js starting at line 7 (+9/-1 lines).'), undefined)
  assert.equal(diffs('edit_file', edit, 'Made 3 replacements in /work/a.js.'), undefined)
  assert.match(diffs('write_file', { Path: '/work/b.js', Content: 'x\n' }, 'Created file.')![0]!.unified, /^--- \/dev\/null\n/)
  assert.equal(diffs('write_file', { Path: '/work/b.js', Content: 'x\n' }, 'Overwrote file.'), undefined)
})

test('following sends only what changed: growth, a rewritten row and a rewind', async (t) => {
  const { adapter, file } = await tempHome(t)
  const rows = [ask(0, 'go'), plan(1, 'a'), output(2, 'waiting', { status: 'RUNNING' })]
  await writeFile(file, jsonl(rows))
  const { tail } = await adapter.read('antigravity:cli.s', { limit: 100 })
  const seen = watch(t, adapter, tail)

  const line = jsonl([plan(3, 'b')])
  await appendFile(file, line.slice(0, 20))
  await new Promise((resolve) => setTimeout(resolve, 1_200))
  assert.equal(seen.length, 0, 'nothing is sent for a partial line')
  await appendFile(file, line.slice(20))
  await waitFor(() => seen.length === 1)
  assert.equal(seen[0]!.id, '3')

  // The same step rewritten in place, as status changes may do.
  await writeFile(file, jsonl([rows[0]!, rows[1]!, output(2, 'ready'), plan(3, 'b')]))
  await waitFor(() => seen.length === 2)
  assert.deepEqual([seen[1]!.id, tools([seen[1]!])[0]!.state], ['1', 'ok'])

  await appendFile(file, jsonl([ask(1, 'instead', { created_at: '2026-01-06T00:00:00Z' })]))
  await waitFor(() => seen.length === 4)
  assert.deepEqual(seen.slice(2).map(({ id, blocks }) => [id, blocks.length]), [['3', 0], ['1', 1]])
})

test('following from a tail that no longer matches sends the messages again', async (t) => {
  const { adapter, file } = await tempHome(t)
  await writeFile(file, jsonl([ask(0, 'go'), plan(1, 'a')]))
  const { tail } = await adapter.read('antigravity:cli.s', { limit: 100 })
  await writeFile(file, jsonl([ask(0, 'other'), plan(1, 'a')]))
  const seen = watch(t, adapter, tail)
  await waitFor(() => seen.length === 2)
  assert.deepEqual(seen.map(({ id }) => id), ['0', '1'])
})
