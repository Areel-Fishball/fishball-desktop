/** Resumed Claude Code sessions, in which old rows are written again with the same id and time. */
import assert from 'node:assert/strict'
import { appendFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Message } from '@fishball-desktop/contract'
import { createClaudeCodeAdapter } from '../src/host/adapters/claude-code.ts'
import { lines, listAll, prompt, put, readAll, result, say, tempHome, textOf, use } from './helpers.ts'

const ask = (n: number) => (n % 2 ? prompt(`#${n}`) : say(`#${n}`, `m${n}`))
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index)
const names = (from: number, to: number) => range(from, to).map((n) => `#${n}`)

async function open(t: TestContext, rows: unknown[]) {
  const home = tempHome(t)
  const file = put(join(home, '.claude/projects/demo/s.jsonl'), lines(...rows))
  const adapter = createClaudeCodeAdapter({ home })
  const { key } = (await listAll(adapter))[0]!
  return { file, adapter, key }
}

/** 300 messages, copies of 101 to 160, then 4 new ones. */
function resumed() {
  const rows = range(1, 304).map(ask)
  return { rows, stored: [...rows.slice(0, 300), ...rows.slice(100, 160), ...rows.slice(300)] }
}

test('the first page is the true newest one, and copies across page boundaries never show', async (t) => {
  const { adapter, key } = await open(t, resumed().stored)
  const newest = await adapter.read(key, { limit: 100 })
  assert.deepEqual(newest.messages.map(textOf), names(205, 304))
  // Small pages end inside the block of copies' originals, and at both of its ends.
  for (const limit of [1, 7, 48, 50, 100, 1_000]) {
    assert.deepEqual((await readAll(adapter, key, limit)).map(textOf), names(1, 304), `limit ${limit}`)
  }
})

test('while following, copies are ignored and new messages arrive once, in order', async (t) => {
  const { rows } = resumed()
  const { file, adapter, key } = await open(t, rows.slice(0, 300))
  const { tail } = await adapter.read(key, { limit: 100 })
  const stop = new AbortController()
  t.after(() => stop.abort())
  const seen: Message[] = []
  void (async () => { for await (const message of adapter.follow(key, tail, stop.signal)) seen.push(message) })()
  const until = async (count: number) => { for (let tries = 0; tries < 200 && seen.length < count; tries++) await sleep(25) }
  appendFileSync(file, lines(...rows.slice(100, 160)))
  await sleep(900)
  assert.deepEqual(seen, [])
  appendFileSync(file, lines(...rows.slice(300, 302), ...rows.slice(250, 260), ...rows.slice(302)))
  await until(4)
  assert.deepEqual(seen.map(textOf), names(301, 304))
  assert.deepEqual(seen, (await adapter.read(key, { limit: 4 })).messages)

  // Replaced by another file: what was known of the old one no longer counts.
  writeFileSync(`${file}.new`, lines(...rows.slice(100, 110), ...rows.slice(100, 105), prompt('fresh')))
  renameSync(`${file}.new`, file)
  await until(15)
  assert.deepEqual(seen.slice(4).map(textOf), [...names(101, 110), 'fresh'])
})

test('a copied call keeps its place and result; ids inside tool data are not row ids', async (t) => {
  const call = say('a1', 'm1', use('t1'))
  const answer = result('r1', 't1', 'out')
  const quoting = say('a2', 'm2', { ...use('t2'), input: { uuid: 'x'.repeat(36) } })
  const nested = { ...say('a3', 'm3', { ...use('t3'), input: { uuid: 'x'.repeat(36) } }) }
  const { adapter, key } = await open(t, [prompt('p1'), call, answer, quoting, nested, prompt('p2'), call, answer, quoting, prompt('p3')])
  const expected = ['p1', 'Read:ok', 'Read:running', 'Read:running', 'p2', 'p3']
  for (const limit of [2, 100]) assert.deepEqual((await readAll(adapter, key, limit)).map(textOf), expected, `limit ${limit}`)
})
