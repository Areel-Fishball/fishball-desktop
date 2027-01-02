/** The folder of a DSH's external agents: what the user has is copied once and never again, to the local DSH without what belongs to Fishball's sessions. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { localAgentsFolder, ownAgentsFolder } from '../../kernel/agents-folder.mjs'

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

/** Fishball's folder and the local DSH's, with what is in their files. */
function two(t, { fishball = {}, local = {} }) {
  const home = mkdtempSync(join(tmpdir(), 'fishball-agents-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const localHome = join(home, 'local-dsh')
  const [from, to] = [join(home, 'dsh-ntr'), join(localHome, 'dsh-ntr')]
  for (const [folder, files] of [[from, fishball], [to, local]]) {
    mkdirSync(folder, { recursive: true })
    for (const [name, value] of Object.entries(files)) writeFileSync(join(folder, name), typeof value === 'string' ? value : JSON.stringify(value))
  }
  const logged = []
  return {
    from, to, logged,
    begin(take) {
      const env = { DSH_NTR_STATE_DIR: from }
      localAgentsFolder(localHome, { take, env, log: (message) => { logged.push(message) } })
      return env
    },
    there: (name) => { const file = join(to, name); return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined },
  }
}
const LIST = 'agents.json'
const CATALOG = 'model-catalog.json'

test('a new local DSH gets the agents, settings and models of Fishball\'s DSH, and nothing of its sessions', (t) => {
  const agents = [{ id: 'one', title: 'One', command: 'one', env: { A_KEY: 'k' } }, { id: 'fishball-own-123', command: 'one' }, { id: 'my-fishball-own-1', command: 'two' }]
  const file = { agents, someSetting: { a: 1 }, chatSessions: [1], conversations: { a: 1 }, subagents: [2], lastUsedAgent: 'one' }
  const { from, to, begin, there, logged } = two(t, { fishball: { [LIST]: file, [CATALOG]: { version: 3, agents: { one: { catalog: {} }, 'fishball-own-123': { catalog: {} } } } } })
  assert.deepEqual(begin(true), { DSH_NTR_STATE_DIR: to })
  assert.deepEqual(there(LIST), { agents: [agents[0], agents[2]], someSetting: { a: 1 } })
  assert.deepEqual(there(CATALOG), { version: 3, agents: { one: { catalog: {} } } })
  assert.deepEqual(JSON.parse(readFileSync(join(from, LIST), 'utf8')), file, 'Fishball keeps its own')
  assert.deepEqual(logged, [])
  if (process.platform !== 'win32') assert.equal(statSync(join(to, LIST)).mode & 0o077, 0, 'keys can be in it')
})

test('one that has agents already gets only what is missing', (t) => {
  const mine = { agents: [{ id: 'both', title: 'Mine' }, { id: 'its-own' }], setting: 'mine', lastUsedAgent: 'its-own', chatSessions: ['mine'] }
  const { begin, there } = two(t, {
    fishball: { [LIST]: { agents: [{ id: 'both', title: 'Fishball' }, { id: 'new' }], setting: 'fishball', another: 1, lastUsedAgent: 'both' }, [CATALOG]: { version: 3, agents: { both: 'fishball', new: 'fishball' } } },
    local: { [LIST]: mine, [CATALOG]: { version: 3, agents: { both: 'mine' } } },
  })
  begin(true)
  const { agents, ...rest } = there(LIST)
  assert.deepEqual(new Map(agents.map((agent) => [agent.id, agent])), new Map([...mine.agents, { id: 'new' }].map((agent) => [agent.id, agent])))
  assert.deepEqual(rest, { setting: 'mine', another: 1, lastUsedAgent: 'its-own', chatSessions: ['mine'] })
  assert.deepEqual(there(CATALOG), { version: 3, agents: { both: 'mine', new: 'fishball' } })
})

test('once the copy is done nothing comes any more', (t) => {
  const { to, begin, there } = two(t, { fishball: { [LIST]: { agents: [{ id: 'new' }] } }, local: { [LIST]: { agents: [] } } })
  assert.deepEqual(begin(false), { DSH_NTR_STATE_DIR: to })
  assert.deepEqual([there(LIST), there(CATALOG)], [{ agents: [] }, undefined])
})

for (const [what, place] of [['the folder itself', (folder) => folder], ['a folder in it', (folder) => join(folder, 'workspaces', 'a')]]) {
  test(`an agent that works in Fishball's folder for agents works in the local one's: ${what}`, (t) => {
    const w = two(t, {})
    writeFileSync(join(w.from, LIST), JSON.stringify({ agents: [{ id: 'one', cwd: place(w.from), allowedCwdRoots: [place(w.from), tmpdir()] }] }))
    w.begin(true)
    assert.deepEqual(w.there(LIST).agents, [{ id: 'one', cwd: place(w.to), allowedCwdRoots: [place(w.to), tmpdir()] }])
  })
}

test('an agent that works elsewhere stays there, also beside that folder under a similar name', (t) => {
  const w = two(t, {})
  const agent = { id: 'one', cwd: `${w.from}-projects`, allowedCwdRoots: [`${w.from}-projects`, tmpdir()] }
  writeFileSync(join(w.from, LIST), JSON.stringify({ agents: [agent] }))
  w.begin(true)
  assert.deepEqual(w.there(LIST).agents, [agent])
})

for (const [what, text] of [['cut short', '{"agents": ['], ['empty', ''], ['only null', 'null'], ['with an agent without a name', '{"agents": [{"command": "x"}]}']]) {
  test(`a list of Fishball that is ${what} does not keep the local DSH from starting`, (t) => {
    const { to, begin } = two(t, { fishball: { [LIST]: text } })
    assert.deepEqual(begin(true), { DSH_NTR_STATE_DIR: to })
  })
}
