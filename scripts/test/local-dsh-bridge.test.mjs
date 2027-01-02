/** What the local DSH answers Fishball about its models and its plugins, on a stand-in of DSH. The real one is in test/local-dsh, but without external agents, which need a network. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { apply } from '../../kernel/local-dsh-bridge.mjs'
import { readTaken } from '../../kernel/local-dsh-taken.mjs'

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

/** @param install what the plugin manager answers to an installation */
function bridge({ selection = { provider: '', model: '' }, agents = [], providers = {}, keys = {}, records = [], logins = [], left = [], install } = {}) {
  writeFileSync(join(home, 'fishball-models.json'), JSON.stringify({ version: 2, logins, left }))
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
    configEditor: { entries: () => [], configuration: () => [] },
    pluginManager: { listBundles: async () => [], installBundle: async () => install },
  })
  let id = 0
  const ask = (op, more) => new Promise((done) => { answers.set(++id, done); process.emit('message', { id, op, ...more }) })
  return { ask, seen, selection: () => selection }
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
  })
}
