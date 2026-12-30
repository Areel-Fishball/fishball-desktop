import assert from 'node:assert/strict'
import { renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import { UnknownSessionError, type Block } from '@fishball-desktop/contract'
import { FIXTURE_HOME } from '@fishball-desktop/contract/fixtures'
import { createClaudeCodeAdapter } from '../src/host/adapters/claude-code.ts'
import { createCodexAdapter } from '../src/host/adapters/codex.ts'
import { BadRequestError } from '../src/host/responses.ts'
import { lines, listAll, prompt, put, readAll, result, say, tempHome, textOf, use } from './helpers.ts'

type Tool = Extract<Block, { type: 'tool' }>
const HUNK = '@@ -1,3 +1,3 @@\n export function greet(name) {\n-  return "Hi " + name\n+  return `Hello, ${name}!`\n }\n'
const claude = createClaudeCodeAdapter({ home: FIXTURE_HOME })
const codex = createCodexAdapter({ home: FIXTURE_HOME })

test('claude code: sessions have a title, and subagents a parent', async () => {
  const sessions = await listAll(claude)
  const parent = sessions.find((session) => !session.parentKey)!
  const child = sessions.find((session) => session.parentKey)!
  assert.equal(sessions.length, 2)
  assert.equal(parent.title, 'Sample claude-code session')
  assert.equal(parent.nativeId, '11111111-1111-4111-8111-111111111111')
  assert.deepEqual([parent.cwd, parent.model, parent.status], ['/work/demo', 'sample-claude', 'idle'])
  assert.equal(child.parentKey, parent.key)
  assert.equal(child.title, 'Check the callers of greet.')
  for (const { key } of sessions) assert.match(key, /^claude-code:[0-9a-f]+$/)
})

test('claude code: rows of one message are merged and tools get their results', async () => {
  const [parent] = (await listAll(claude)).filter((session) => !session.parentKey)
  const { messages, before } = await claude.read(parent!.key, { limit: 100 })
  assert.equal(before, undefined)
  assert.deepEqual(messages.map(textOf), [
    'Make the greeting friendlier.',
    'I should read the file before changing it.|Read:ok',
    'Edit:ok',
    'Bash:error',
    'Done. `greet` now returns **Hello, name!**',
  ])
  const edit = messages[2]!.blocks[0] as Tool
  assert.equal(edit.output, 'File updated.')
  assert.deepEqual(edit.diffs, [{ path: '/work/demo/greet.js', unified: `--- a/work/demo/greet.js\n+++ b/work/demo/greet.js\n${HUNK}` }])
})

test('codex: item_completed wins over response_item', async () => {
  const session = (await listAll(codex)).find(({ nativeId }) => nativeId.endsWith('222222222222'))!
  assert.deepEqual([session.title, session.cwd, session.model], ['Sample codex session', '/work/demo', 'sample-codex'])
  const { messages } = await codex.read(session.key, { limit: 100 })
  assert.deepEqual(messages.map(textOf), [
    'Make the greeting friendlier.',
    'I should read the file before changing it.',
    'shell:ok',
    'apply_patch:ok',
    'shell:error',
    'sample.lookup:ok',
    'Done. `greet` now returns **Hello, name!**',
  ])
  assert.ok((messages[3]!.blocks[0] as Tool).diffs![0]!.unified.endsWith(HUNK))
  assert.deepEqual((messages[4]!.blocks[0] as Tool).input, { command: 'npm test', cwd: '/work/demo' })
})

test('codex: a compressed file with only response_item is read too', async () => {
  const session = (await listAll(codex)).find(({ nativeId }) => nativeId.endsWith('222222222220'))!
  assert.equal(session.title, 'Sample compressed codex session')
  const all = await readAll(codex, session.key, 100)
  assert.deepEqual(all.map(textOf), [
    'Make the greeting friendlier.',
    'I should read the file before changing it.',
    'shell:ok',
    'apply_patch:ok',
    'Done. `greet` now returns **Hello, name!**',
  ])
  assert.equal((all[3]!.blocks[0] as Tool).diffs![0]!.path, '/work/demo/greet.js')
  assert.deepEqual(await readAll(codex, session.key, 2), all, 'paged')
})

test('codex: a prompt that starts with a tag is the user\'s, unless the tag is one of Codex', async (t) => {
  const home = tempHome(t)
  const id = '33333333-2222-4222-8222-222222222222'
  const own = ['<environment_context>\n<cwd>/w</cwd>', '<user_instructions>\nx', '<codex_internal_context source="goal">x', '<skill>\nx', '<turn_aborted>x', '<INSTRUCTIONS>x']
  const asked = ['<div class="a"> why is this not centred?', '<T extends string> does what?', '<button>', '<my-element> is not drawn']
  const rows = [
    { type: 'session_meta', payload: { id, cwd: '/w', timestamp: '2026-01-05T09:00:00Z' } },
    ...[...own, ...asked].map((text) => ({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })),
  ]
  put(join(home, '.codex/sessions/2026/01/05', `rollout-2026-01-05T09-00-00-${id}.jsonl`), lines(...rows.map((row) => ({ timestamp: '2026-01-05T09:00:00Z', ...row }))))
  const adapter = createCodexAdapter({ home })
  const [session] = await listAll(adapter)
  assert.equal(session!.title, asked[0])
  const { messages } = await adapter.read(session!.key, { limit: 100 })
  assert.deepEqual(messages.map(textOf), asked)
})

/** Long enough for several read chunks, with messages whose parts are far apart in every way we know of. */
function longTranscript(): unknown[] {
  const rows: unknown[] = []
  for (let n = 0; n < 400; n++) {
    rows.push(prompt(`p${n}`, `prompt ${n} ${'é'.repeat(n * 7)}`))
    rows.push({ type: 'api-request-blob', blob: 'x'.repeat(n % 50 === 0 ? 300_000 : 10) })
    // Two parallel tools; their results and another prompt come between the rows of the message.
    rows.push(say(`a${n}`, `m${n}`, use(`t${n}`)), result(`r${n}`, `t${n}`), prompt(`q${n}`), say(`b${n}`, `m${n}`, use(`u${n}`)))
    rows.push(say(`c${n}`, `z${n}`), result(`s${n}`, `u${n}`, 'late'))
  }
  return rows
}

test('pages of any size add up to the whole transcript', async (t) => {
  const home = tempHome(t)
  put(join(home, '.claude/projects/demo/s.jsonl'), lines(...longTranscript()))
  const adapter = createClaudeCodeAdapter({ home })
  const { key } = (await listAll(adapter))[0]!
  const all = await readAll(adapter, key, 10_000)
  assert.equal(all.length, 1_600)
  assert.deepEqual(all.slice(0, 4).map(({ id }) => id), ['p0', 'm0', 'q0', 'z0'])
  assert.ok(all.every(({ blocks }) => blocks.every((block) => block.type !== 'tool' || block.state === 'ok')))
  assert.ok(all.filter(({ id }) => id.startsWith('m')).every(({ blocks }) => blocks.length === 2))
  for (const limit of [7, 100]) assert.deepEqual(await readAll(adapter, key, limit), all)
})

test('a page token for content that was rewritten is refused', async (t) => {
  const home = tempHome(t)
  const file = put(join(home, '.claude/projects/demo/s.jsonl'), lines(...Array.from({ length: 50 }, (_, n) => prompt(`old${n}`))))
  const adapter = createClaudeCodeAdapter({ home })
  const { key } = (await listAll(adapter))[0]!
  const { before } = await adapter.read(key, { limit: 10 })
  writeFileSync(file, lines(...Array.from({ length: 60 }, (_, n) => prompt(`new${n}`))))
  await assert.rejects(adapter.read(key, { before, limit: 10 }), BadRequestError)
  for (const bad of ['', '../x', '10', `${before}x`]) await assert.rejects(adapter.read(key, { before: bad, limit: 10 }), BadRequestError)
})

test('links cannot lead out of the agent folders, and keys are not paths', async (t) => {
  const home = tempHome(t)
  const secret = put(join(home, 'outside/secret.jsonl'), lines(prompt('secret')))
  const project = join(home, '.claude/projects/demo')
  const file = put(join(project, 'real.jsonl'), lines(prompt('fine')))
  symlinkSync(secret, join(project, 'link.jsonl'))
  symlinkSync(join(home, 'outside'), join(home, '.claude/projects/linked'))
  const rollout = 'rollout-2026-01-05T09-00-00-22222222-2222-4222-8222-222222222222.jsonl'
  put(join(home, '.codex/sessions/note.txt'), '')
  symlinkSync(secret, join(home, '.codex/sessions', rollout))

  const adapter = createClaudeCodeAdapter({ home })
  const sessions = await listAll(adapter)
  assert.deepEqual(sessions.map(({ nativeId }) => nativeId), ['real'])
  assert.deepEqual(await listAll(createCodexAdapter({ home })), [])
  for (const key of ['claude-code:demo/real', 'claude-code:../../outside/secret', 'claude-code:', `claude-code:${file}`]) {
    await assert.rejects(adapter.read(key, { limit: 10 }), UnknownSessionError)
  }

  // Swapped for a link after it was listed: the file itself, then its folder.
  rmSync(file)
  symlinkSync(secret, file)
  await assert.rejects(adapter.read(sessions[0]!.key, { limit: 10 }), UnknownSessionError)
  renameSync(project, `${project}-moved`)
  put(join(home, 'outside/real.jsonl'), lines(prompt('secret')))
  symlinkSync(join(home, 'outside'), project)
  await assert.rejects(adapter.read(sessions[0]!.key, { limit: 10 }), UnknownSessionError)
})

test('a running process marks its session live; the key files beside it are left alone', async (t) => {
  const home = tempHome(t)
  for (const name of ['busy', 'waiting', 'gone']) put(join(home, `.claude/projects/demo/${name}.jsonl`), lines(prompt(name)))
  const state = (sessionId: string, status: string) => JSON.stringify({ sessionId, status })
  put(join(home, `.claude/sessions/${process.pid}.json`), state('busy', 'busy'))
  put(join(home, `.claude/sessions/${process.ppid}.json`), state('waiting', 'idle'))
  put(join(home, '.claude/sessions/999999999.json'), state('gone', 'busy'))
  put(join(home, `.claude/sessions/${process.pid}.abc.key`), state('gone', 'busy'))
  const statuses = Object.fromEntries((await listAll(createClaudeCodeAdapter({ home }))).map(({ nativeId, status }) => [nativeId, status]))
  assert.deepEqual(statuses, { busy: 'live', waiting: 'idle', gone: 'idle' })
})

test('codex: archived and compressed copies of one session are listed once', async (t) => {
  const home = tempHome(t)
  const id = '22222222-2222-4222-8222-222222222222'
  const name = `rollout-2026-01-05T09-00-00-${id}.jsonl`
  const content = lines({ timestamp: '2026-01-05T09:00:00Z', ordinal: 0, type: 'session_meta', payload: { id, cwd: '/w', history_mode: 'paginated' } })
  put(join(home, '.codex/sessions/2026/01/05', `${name}.zst`), zstdCompressSync(Buffer.from(content)))
  put(join(home, '.codex/archived_sessions', name), content)
  const sessions = await listAll(createCodexAdapter({ home }))
  assert.deepEqual(sessions.map(({ key, cwd }) => [key, cwd]), [[`codex:${id}`, '/w']])
})
