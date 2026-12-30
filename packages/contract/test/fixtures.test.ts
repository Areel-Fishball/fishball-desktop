import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { zstdDecompressSync } from 'node:zlib'
import { AGENT_KINDS, agentOfKey } from '../src/index.ts'
import { FIXTURE_FILES, FIXTURE_HOME } from '../src/fixtures.ts'
import { SAMPLE_MESSAGES, SAMPLE_SESSIONS } from '../src/sample.ts'

const bytes = (name: keyof typeof FIXTURE_FILES) => readFileSync(join(FIXTURE_HOME, FIXTURE_FILES[name]))
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function frameStarts(data: Buffer): number[] {
  const starts: number[] = []
  for (let at = data.indexOf(MAGIC); at !== -1; at = data.indexOf(MAGIC, at + 1)) starts.push(at)
  return starts
}

/** Complete, well-formed rows; asserts exactly one malformed line and a cut-off tail. */
function checkRows(text: string): string {
  const lines = text.split('\n')
  const tail = lines.pop() ?? ''
  assert.notEqual(tail, '', 'the last record is cut off')
  assert.throws(() => JSON.parse(tail))
  const bad = lines.filter((line) => { try { JSON.parse(line); return false } catch { return true } })
  assert.equal(bad.length, 1, 'one malformed line')
  return lines.join('\n')
}

test('plain transcripts have a diff, thinking, a malformed line and a cut-off tail', () => {
  assert.match(checkRows(bytes('claudeCode').toString()), /"thinking".*structuredPatch/s)
  assert.match(checkRows(bytes('codex').toString()), /"Reasoning".*unified_diff/s)
  assert.match(checkRows(bytes('antigravity').toString()), /"thinking".*Replacement/s)
})

test('the compressed codex transcript has only response_item content', () => {
  const text = checkRows(zstdDecompressSync(bytes('codexZst')).toString())
  assert.match(text, /apply_patch/)
  assert.doesNotMatch(text, /item_completed/)
})

test('the dsh transcript is several zstd frames and the last one is partial', () => {
  const data = bytes('dsh')
  const starts = frameStarts(data)
  assert.equal(starts.length, 6)
  const last = starts.at(-1)!
  const text = zstdDecompressSync(data.subarray(0, last)).toString()
  assert.match(text, /"reasoning".*"diffs"/s)
  assert.equal(text.split('\n').filter((line) => line.includes('not JSON')).length, 1)
  assert.throws(() => zstdDecompressSync(data.subarray(last)))
})

test('sample data covers every agent and every block type', () => {
  assert.deepEqual(SAMPLE_SESSIONS.map((session) => session.agent), [...AGENT_KINDS])
  for (const session of SAMPLE_SESSIONS) assert.equal(agentOfKey(session.key), session.agent)
  const types = new Set(SAMPLE_MESSAGES.flatMap((message) => message.blocks.map((block) => block.type)))
  assert.deepEqual([...types].sort(), ['notice', 'text', 'thinking', 'tool'])
  assert.equal(agentOfKey('other:x'), undefined)
  assert.equal(agentOfKey('codex'), undefined)
})
