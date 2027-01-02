/** What the local DSH answers Fishball about its models and its plugins, on a stand-in of DSH. The real one is in test/local-dsh, but without external agents, which need a network. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { on, once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { apply } from '../../kernel/local-dsh-bridge.mjs'
import { readTaken } from '../../kernel/local-dsh-taken.mjs'
import { track } from '../lib/cleanup.mjs'

const BEFORE = { send: process.send, connected: process.connected, DSH_HOME: process.env.DSH_HOME }
let home
let ends
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'fishball-bridge-')); process.env.DSH_HOME = home; process.connected = true; ends = [] })
afterEach(() => {
  for (const end of ends) end()
  rmSync(home, { recursive: true, force: true })
  Object.assign(process, { send: BEFORE.send, connected: BEFORE.connected })
  if (BEFORE.DSH_HOME === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = BEFORE.DSH_HOME
})

const AGENTS = [{ id: 'claude', title: 'Claude Code', models: [{ id: 'opus', name: 'Opus' }] }, { id: 'plain', title: 'Plain', models: [] }]
const GROUPS = [{ id: 'mine', name: 'Mine', models: [{ id: 'one', name: 'One' }] }]

/**
 * @param install what the plugin manager answers to an installation, or a function that does it
 * @param bundles what the plugin manager lists, also as a function
 * @param here the rows of this DSH: `config` as it is, `inherited` as it began
 */
function bridge({ selection = { provider: '', model: '' }, agents = [], providers = {}, keys = {}, records = [], logins = [], left = [], trying, install, bundles = [], here = [] } = {}) {
  writeFileSync(join(home, 'fishball-models.json'), JSON.stringify({ version: 2, logins, left, trying }))
  const result = async () => (typeof install === 'function' ? install() : install)
  const entries = here.map(({ id, config }) => ({ options: { id, config } }))
  const before = process.listeners('SIGTERM')
  const answers = new Map()
  const seen = { models: [] }
  process.send = (message) => {
    if (message.op === 'model') seen.models.push(message.model)
    if (message.re !== undefined) answers.get(message.re)(message)
  }
  const services = { ntrLlm: { listAgents: () => agents }, modelController: { catalog: async () => ({ default: selection, groups: [...GROUPS, ...agents.length > 0 ? [{ id: 'acp', name: 'ACP', models: agents.map(({ id, title }) => ({ id, name: title })) }] : []] }) } }
  apply({
    get: (name) => services[name], on: () => {}, effect: (start) => { ends.push(start()) },
    dshConnectorTokens: {}, loader: { await: async () => {} },
    agentDefaultModel: { currentSelection: () => selection }, llm: { listProviders: () => Object.keys(providers).map((id) => ({ id })) },
    settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers } }], replace: async (_ns, value) => { selection = value } },
    credentials: { resolve: async (ref) => (keys[ref] === undefined ? undefined : { value: keys[ref] }), listRecords: async () => records.map((key) => ({ key, kind: 'grant' })) },
    configEditor: {
      entries: () => entries, configuration: () => entries.map((entry, index) => ({ entry, inherited: here[index].inherited })),
      editRow: async (entry, edit) => { entry.options.config = edit(structuredClone(entry.options.config)) },
    },
    pluginManager: { listBundles: async () => (typeof bundles === 'function' ? bundles() : bundles), installBundle: result, setBundleEnabled: result },
  })
  /** As at SIGTERM, without ending this process. */
  const terminate = () => { for (const listener of process.listeners('SIGTERM')) if (!before.includes(listener)) listener('SIGTERM') }
  let id = 0
  const ask = (op, more) => new Promise((done) => { answers.set(++id, done); process.emit('message', { id, op, ...more }) })
  return { ask, seen, terminate, selection: () => selection, configs: () => Object.fromEntries(entries.map(({ options }) => [options.id, options.config])) }
}

test('what can be the default model: the providers\' models under the provider\'s name, and the agents, each with its models, under none', async () => {
  const { value } = await bridge({ selection: { provider: 'mine', model: 'one' }, agents: AGENTS }).ask('models')
  assert.deepEqual(value.chosen, { provider: 'mine', model: 'one' })
  assert.deepEqual(value.options.filter(({ group }) => group !== undefined), [{ provider: 'mine', group: 'Mine', model: 'one', name: 'One' }])
  assert.deepEqual(value.options.filter(({ group }) => group === undefined).map(({ provider, model }) => [provider, model]), [['acp', 'claude'], ['acp', 'claude@opus'], ['acp', 'plain']])
  assert.ok(value.options.every(({ name }) => name))
})

test('none is chosen yet: the answer names none', async () => { assert.equal((await bridge().ask('models')).value.chosen, undefined) })

for (const choice of [{ provider: 'mine', model: 'one' }, { provider: 'acp', model: 'claude' }, { provider: 'acp', model: 'claude@opus' }]) {
  test(`${choice.provider}/${choice.model} is made the default model`, async () => {
    const { ask, selection } = bridge({ agents: AGENTS })
    assert.equal((await ask('choose', choice)).ok, true)
    assert.deepEqual(selection(), choice)
  })
}
for (const choice of [{ provider: 'mine', model: 'two' }, { provider: 'nobody', model: 'one' }, { provider: 'acp', model: 'claude@gone' }]) {
  test(`${choice.provider}/${choice.model}, which is not there, is not made the default model`, async () => {
    const { ask, selection } = bridge({ agents: AGENTS })
    assert.equal((await ask('choose', choice)).ok, false)
    assert.deepEqual(selection(), { provider: '', model: '' })
  })
}

const MINE = { selection: { provider: 'mine', model: 'one' }, providers: { mine: { apiKeyEnv: 'MINE_KEY' } } }
const ACCOUNT = { selection: { provider: 'account', model: 'one' }, providers: { account: {} }, logins: ['account'] }
for (const [what, options, expected] of [
  ['nothing is chosen', {}, 'none'],
  ['its provider is not there', { selection: { provider: 'gone', model: 'one' } }, 'none'],
  ['its key is not there', MINE, 'none'], ['its key is there', { ...MINE, keys: { MINE_KEY: 'sk' } }, 'ok'],
  ['it needs no key', { ...ACCOUNT, logins: [] }, 'ok'], ['it needs a sign-in', ACCOUNT, 'login'], ['it was signed in to here', { ...ACCOUNT, records: ['llm-pi-ai/account'] }, 'ok'],
  ['it is an agent', { selection: { provider: 'acp', model: 'claude' }, agents: AGENTS }, 'ok'], ['it is an agent with a model', { selection: { provider: 'acp', model: 'claude@opus' }, agents: AGENTS }, 'ok'],
  ['it is an agent that is not installed', { selection: { provider: 'acp', model: 'gone' }, agents: AGENTS }, 'none'],
]) {
  test(`whether the default model can be used, when ${what}: ${expected}`, async () => {
    const { ask, seen } = bridge(options)
    await ask('state')
    assert.equal(seen.models.at(-1), expected)
  })
}

const PLUGIN = { plugin: { name: 'one', spec: 'one@1.0.0', version: '1.0.0', enabled: true }, rows: [] }
const failed = (kind) => ({ application: 'failed', packageResult: { kind, exitCode: 1, output: '' } })
for (const [what, install, left] of [
  ...['network', 'timeout', 'pnpm-missing', 'disk-full'].map((kind) => [kind, failed(kind), ['one', 'two']]),
  ...['not-found', 'no-matching-version', 'integrity', 'build-blocked'].map((kind) => [kind, failed(kind), ['two']]),
  ['nothing, it is installed', { application: 'applied' }, ['two']],
]) {
  test(`a plugin that is stopped by ${what} is ${left.includes('one') ? 'left for the next start' : 'not tried again'}`, async () => {
    const { ask } = bridge({ left: ['one', 'two'], install })
    await ask('plugin', PLUGIN)
    assert.deepEqual([readTaken(home).left, (await ask('state')).value.left], [left, left])
    assert.equal(readTaken(home).trying, undefined, 'it did not end DSH')
  })
}

const OPTIONAL = { plugin: { name: 'one', enabled: true }, rows: [] }
const applied = { application: 'applied' }
const noted = () => readTaken(home).trying

for (const [what, message, bundles] of [['installed', PLUGIN, []], ['switched on', OPTIONAL, [{ name: 'one', optional: true, installed: false, enabled: false, rows: [] }]]]) {
  test(`before a plugin is ${what} its name is noted, and the note stays until it has run for about a second`, async () => {
    let atStart
    let began
    const { ask } = bridge({ left: ['one', 'two'], bundles, install: () => { atStart = readTaken(home); began = Date.now(); return applied } })
    const done = ask('plugin', message)
    await sleep(500)
    assert.deepEqual([atStart.trying, atStart.left, noted()], ['one', ['one', 'two'], 'one'])
    assert.equal((await done).value.isThere, true)
    const ms = Date.now() - began
    assert.ok(ms > 800 && ms < 3_000, `${ms} ms`)
    assert.deepEqual([noted(), readTaken(home).left], [undefined, ['two']])
  })
}

for (const [what, there] of [['installed', { installed: true, enabled: false }], ['switched on', { installed: false, enabled: true }]]) {
  test(`a plugin that is ${what} already is not noted`, async () => {
    const seen = []
    const { ask } = bridge({ left: ['one'], install: () => assert.fail('it is there'), bundles: () => { seen.push(noted()); return [{ name: 'one', optional: true, rows: [], ...there }] } })
    const done = ask('plugin', PLUGIN)
    await sleep(300)
    seen.push(noted())
    assert.equal((await done).value.isThere, true)
    assert.ok(seen.length > 1 && seen.every((name) => name === undefined), seen.join())
    assert.deepEqual(readTaken(home).left, [])
  })
}

test('an installation that throws leaves no note', async () => {
  const { ask } = bridge({ left: ['one'], install: () => { throw new Error('no') } })
  assert.equal((await ask('plugin', PLUGIN)).ok, false)
  assert.equal(noted(), undefined)
})

test('a start that finds a note says which plugin ended the last run, and tries only the others; the next start knows nothing of it', async () => {
  const { ask } = bridge({ left: ['one', 'two'], trying: 'one', install: applied })
  assert.deepEqual((await ask('state')).value, { isWhole: true, left: ['two'], ended: 'one' })
  assert.deepEqual(readTaken(home), { isNew: false, isWhole: true, logins: [], left: ['two'] })
  await ask('plugin', { plugin: { ...PLUGIN.plugin, name: 'two', spec: 'two@1.0.0' }, rows: [] })
  assert.deepEqual((await ask('state')).value, { isWhole: true, left: [], ended: 'one' }, 'for all of this run')
  while (ends.length > 0) ends.pop()()
  assert.equal((await bridge({ left: readTaken(home).left, trying: noted() }).ask('state')).value.ended, undefined)
})

test('an end that is asked for while a plugin is installed: it is not blamed, and stays left', async () => {
  const { ask, terminate } = bridge({ left: ['one', 'two'], install: () => new Promise(() => {}) })
  void ask('plugin', PLUGIN)
  await sleep(100)
  assert.equal(noted(), 'one')
  terminate()
  assert.deepEqual(readTaken(home), { isNew: false, isWhole: true, logins: [], left: ['one', 'two'] })
})

test('an end that is asked for just before the installation begins: no note is left behind', async () => {
  let list
  const { ask, terminate } = bridge({ left: ['one'], install: () => new Promise(() => {}), bundles: () => new Promise((done) => { list = done }) })
  void ask('plugin', PLUGIN)
  await sleep(50)
  terminate()
  list([])
  await sleep(50)
  assert.deepEqual([noted(), readTaken(home).left], [undefined, ['one']])
})

test('an installation that fails because the end was asked for: the plugin stays left', async () => {
  let fail
  const { ask, terminate } = bridge({ left: ['one'], install: () => new Promise((done) => { fail = done }) })
  const done = ask('plugin', PLUGIN)
  await sleep(50)
  terminate()
  // What a package manager that is ended with DSH answers.
  fail(failed('unknown'))
  await done
  assert.deepEqual([noted(), readTaken(home).left], [undefined, ['one']])
})

/** The bridge with kernel/lifetime.mjs in a process of its own. Its installation never ends, and like DSH it ends itself a moment after SIGTERM. */
const PROCESS = `
import { endWithParent } from ${JSON.stringify(new URL('../../kernel/lifetime.mjs', import.meta.url).href)}
import { apply } from ${JSON.stringify(new URL('../../kernel/local-dsh-bridge.mjs', import.meta.url).href)}
endWithParent()
setInterval(() => {}, 1_000) // DSH's page
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 50))
apply({ get() {}, on() {}, effect(start) { start() }, pluginManager: { listBundles: async () => [], installBundle() { process.send('installing'); return new Promise(() => {}) } } })
`
const IS_WINDOWS = process.platform === 'win32'
for (const [what, end, left] of [
  ...IS_WINDOWS ? [] : [['SIGTERM', (child) => child.kill('SIGTERM'), true]],
  ['the message to stop', (child) => child.send('fishball-stop'), true], ['the end of Fishball', (child) => child.disconnect(), true],
  ['a crash', (child) => child.kill('SIGKILL'), false],
]) {
  test(`${what} in an installation ${left ? 'leaves no note' : 'leaves the note'}`, async (t) => {
    writeFileSync(join(home, 'fishball-models.json'), JSON.stringify({ version: 2, logins: [], left: ['one'] }))
    const child = spawn(process.execPath, ['--input-type=module', '-e', PROCESS], { env: { ...process.env, DSH_HOME: home }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
    track(child.pid)
    t.after(() => child.kill('SIGKILL'))
    const ended = once(child, 'exit')
    child.send({ op: 'plugin', id: 1, ...PLUGIN })
    for await (const [message] of on(child, 'message')) if (message === 'installing') break
    assert.equal(noted(), 'one')
    end(child)
    await ended
    assert.deepEqual([noted(), readTaken(home).left], [left ? undefined : 'one', ['one']])
  })
}

test('with a plugin only the settings of its own rows are written, and what was set in them here stays', async () => {
  const set = (id, path, value) => ({ id, changes: [{ path, value }] })
  const rows = [
    set('its-row', ['color'], 'blue'), set('its-other', ['size'], 2), set('mcp-manager', ['servers', 'removed-here'], { url: 'x' }),
    set('mcp-manager', ['servers', 'new-in-fishball'], { url: 'x' }), set('ui-theme', ['preference'], 'dark'), set('of-another', ['color'], 'blue'),
  ]
  const here = [
    { id: 'its-row', config: { color: 'red', size: 1 }, inherited: { color: 'red', size: 1 } }, { id: 'its-other', config: { size: 7 }, inherited: { size: 1 } },
    { id: 'mcp-manager', config: { servers: {} }, inherited: { servers: {} } }, { id: 'ui-theme', config: { preference: 'system' }, inherited: { preference: 'system' } },
    { id: 'of-another', config: { color: 'red' }, inherited: { color: 'red' } },
  ]
  let isThere = false
  const { ask, configs } = bridge({
    left: ['one'], here, install: () => { isThere = true; return applied },
    bundles: () => (isThere ? [{ name: 'one', installed: true, enabled: true, rows: [{ rowId: 'its-row' }, { rowId: 'its-other' }] }] : []),
  })
  assert.equal((await ask('plugin', { ...PLUGIN, rows })).value.isThere, true)
  assert.deepEqual(configs(), { 'its-row': { color: 'blue', size: 1 }, 'its-other': { size: 7 }, 'mcp-manager': { servers: {} }, 'ui-theme': { preference: 'system' }, 'of-another': { color: 'red' } })
})
