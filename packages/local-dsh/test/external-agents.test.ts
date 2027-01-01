/** The folder of the local DSH's external agents: what the user has is copied once and never again. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { agentsFolder } from '../src/host/external-agents.ts'

function world(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'fishball-agents-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const [theirs, home] = [join(temp, 'theirs'), join(temp, 'local-dsh')]
  for (const folder of [theirs, home]) mkdirSync(folder)
  const logged: string[] = []
  return {
    theirs: join(theirs, 'agents.json'), ours: join(home, 'dsh-ntr', 'agents.json'), logged,
    start: () => agentsFolder(home, { DSH_NTR_STATE_DIR: theirs }, (message) => { logged.push(message) }),
    folder: join(home, 'dsh-ntr'),
  }
}

test('the list is copied at the first start, for this user only, and each goes its own way after that', (t) => {
  const { theirs, ours, start, folder, logged } = world(t)
  writeFileSync(theirs, 'first')
  assert.deepEqual(start(), { DSH_NTR_STATE_DIR: folder })
  assert.equal(readFileSync(ours, 'utf8'), 'first')
  if (process.platform !== 'win32') assert.equal(statSync(folder).mode & 0o777, 0o700)
  writeFileSync(theirs, 'second')
  writeFileSync(ours, 'mine')
  start()
  assert.deepEqual([readFileSync(theirs, 'utf8'), readFileSync(ours, 'utf8'), logged], ['second', 'mine', []])
})

test('a user without agents gets a folder of its own and nothing in it', (t) => {
  const { ours, start, folder } = world(t)
  assert.deepEqual(start(), { DSH_NTR_STATE_DIR: folder })
  assert.equal(existsSync(ours), false)
})

test('a list that cannot be read does not keep the local DSH from starting', (t) => {
  const { theirs, ours, start, folder, logged } = world(t)
  mkdirSync(theirs)
  assert.deepEqual(start(), { DSH_NTR_STATE_DIR: folder })
  assert.deepEqual([existsSync(ours), logged.length], [false, 1])
})
