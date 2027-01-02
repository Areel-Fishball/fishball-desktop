/** What the local DSH remembers of the copy that it got of Fishball's DSH. */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readTaken, saveTaken } from '../../kernel/local-dsh-taken.mjs'

const FILE = 'fishball-models.json'
function home(t, text) {
  const folder = mkdtempSync(join(tmpdir(), 'fishball-taken-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  if (text !== undefined) writeFileSync(join(folder, FILE), text)
  return folder
}

for (const [what, text, expected] of [
  ['none: everything is to be copied', undefined, { isNew: true, isWhole: false, logins: [], left: [] }],
  ['one that is cut short: as if there were none', '{"version":2,', { isNew: true, isWhole: false, logins: [], left: [] }],
  ['version 1, which had only the models: there is more to copy', '{"version":1,"logins":["openai-codex"]}', { isNew: false, isWhole: false, logins: ['openai-codex'], left: [] }],
  ['version 2: done', '{"version":2,"logins":[],"left":[]}', { isNew: false, isWhole: true, logins: [], left: [] }],
  ['version 2 with plugins left: only those', '{"version":2,"logins":[],"left":["one"]}', { isNew: false, isWhole: true, logins: [], left: ['one'] }],
  ['version 2 with one that is being installed', '{"version":2,"logins":[],"left":["one"],"trying":"one"}', { isNew: false, isWhole: true, logins: [], left: ['one'], trying: 'one' }],
]) test(`the marker is ${what}`, (t) => { assert.deepEqual(readTaken(home(t, text)), expected) })

test('what is saved is read again, in place of what was there, and nothing else is left behind', (t) => {
  const folder = home(t, '{"version":1,"logins":[]}')
  saveTaken(folder, { logins: ['account'], left: ['one', 'two'] })
  assert.deepEqual(readTaken(folder), { isNew: false, isWhole: true, logins: ['account'], left: ['one', 'two'] })
  saveTaken(folder, { logins: ['account'], left: [] })
  assert.deepEqual(readTaken(folder).left, [])
  assert.deepEqual(readdirSync(folder), [FILE])
})

test('the plugin that is being installed is noted beside the others, and the note goes when it is saved without one', (t) => {
  const folder = home(t)
  saveTaken(folder, { logins: ['account'], left: ['one', 'two'], trying: 'one' })
  assert.deepEqual(readTaken(folder), { isNew: false, isWhole: true, logins: ['account'], left: ['one', 'two'], trying: 'one' })
  saveTaken(folder, { logins: ['account'], left: ['two'] })
  assert.deepEqual(readTaken(folder), { isNew: false, isWhole: true, logins: ['account'], left: ['two'] })
  assert.deepEqual(readdirSync(folder), [FILE])
})
