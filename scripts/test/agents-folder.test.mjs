/** The folder of a DSH's external agents: what the user has is copied once and never again. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ownAgentsFolder } from '../../kernel/agents-folder.mjs'

function world(t) {
  const temp = mkdtempSync(join(tmpdir(), 'fishball-agents-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const home = join(temp, 'dsh')
  const logged = []
  const start = (dshHome, theirs) => {
    const env = { DSH_NTR_STATE_DIR: theirs }
    ownAgentsFolder(dshHome, env, (message) => { logged.push(message) })
    return env
  }
  mkdirSync(join(temp, 'theirs'))
  return { theirs: join(temp, 'theirs', 'agents.json'), ours: join(home, 'dsh-ntr', 'agents.json'), folder: join(home, 'dsh-ntr'), home, logged, start, begin: () => start(home, join(temp, 'theirs')) }
}

test('the list is copied at the first start, for this user only, and each goes its own way after that', (t) => {
  const { theirs, ours, begin, folder, logged } = world(t)
  writeFileSync(theirs, 'first')
  assert.deepEqual(begin(), { DSH_NTR_STATE_DIR: folder })
  assert.equal(readFileSync(ours, 'utf8'), 'first')
  if (process.platform !== 'win32') assert.equal(statSync(folder).mode & 0o777, 0o700)
  writeFileSync(theirs, 'second')
  writeFileSync(ours, 'mine')
  begin()
  assert.deepEqual([readFileSync(theirs, 'utf8'), readFileSync(ours, 'utf8'), logged], ['second', 'mine', []])
})

test('the local DSH, which Fishball\'s DSH starts, has one of its own beside that', (t) => {
  const { theirs, ours, begin, home, start } = world(t)
  writeFileSync(theirs, 'first')
  const local = join(home, 'local-dsh')
  assert.deepEqual(start(local, begin().DSH_NTR_STATE_DIR), { DSH_NTR_STATE_DIR: join(local, 'dsh-ntr') })
  writeFileSync(join(local, 'dsh-ntr', 'agents.json'), 'local')
  assert.equal(readFileSync(ours, 'utf8'), 'first')
})

test('a user without agents gets a folder of its own and nothing in it', (t) => {
  const { ours, begin, folder } = world(t)
  assert.deepEqual(begin(), { DSH_NTR_STATE_DIR: folder })
  assert.equal(existsSync(ours), false)
})

test('a list that cannot be read does not keep the DSH from starting', (t) => {
  const { theirs, ours, begin, folder, logged } = world(t)
  mkdirSync(theirs)
  assert.deepEqual(begin(), { DSH_NTR_STATE_DIR: folder })
  assert.deepEqual([existsSync(ours), logged.length], [false, 1])
})
