/** What the local DSH is given of Fishball's DSH, and what never leaves it. That it arrives is tested with a real DSH in test/local-dsh. */
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { readCopy } from '../src/host/copy.ts'

type Config = Record<string, unknown>
interface Row { id: string, name?: string, config?: Config, inherited?: Config, override?: Config, inserted?: boolean, disabled?: boolean }
type Bundle = Partial<{ name: string, installed: boolean, optional: boolean, enabled: boolean, source: string, version: string, update: 'registry' | 'git', rows: string[], overrides: string[] }>
interface World { rows?: Row[], bundles?: Bundle[], keys?: Record<string, string>, records?: Record<string, { kind: string }> }

const PROFILE = resolve('/fishball/profiles/fishball')
/** A row that the user has set: DSH keeps it whole, with what it had before. */
const set = (id: string, inherited: Config, changed: Config): Row => ({ id, inherited, override: { ...inherited, ...changed }, config: { ...inherited, ...changed } })
const plugin = (name: string, more: Bundle = {}): Bundle => ({ name, installed: true, enabled: true, version: '1.2.3', source: '^1.0.0', update: 'registry', ...more })

const read = ({ rows = [], bundles = [], keys = {}, records = {} }: World) => readCopy({
  configEditor: {
    documentPath: resolve(PROFILE, 'cordis.patch.yml'),
    configuration: () => rows.map(({ id, name = `plugin-of-${id}`, config = {}, inherited = {}, override = {}, inserted = false, disabled = false }) => ({ entry: { disabled, options: { id, name, config, disabled: { __jsExpr: String(disabled) } } }, inherited, override, inserted })),
  },
  pluginManager: {
    listBundles: async () => bundles.map(({ rows: ids = [], overrides = [], installed = false, optional = false, enabled = false, ...bundle }) => ({ ...bundle, installed, optional, enabled, overrides, rows: ids.map((rowId) => ({ rowId, moduleName: rowId })) })),
  },
  credentials: {
    resolve: async (ref: string) => { const value = keys[String(ref)]; return value === undefined ? undefined : { value } },
    listRecords: async () => Object.entries(records).map(([key, { kind }]) => ({ key, kind })),
    readRecord: async (key: string) => records[key],
  },
} as unknown as Parameters<typeof readCopy>[0], resolve('/fishball'))

/** Each row's changes as one object again. */
function settingsOf({ rows }: Awaited<ReturnType<typeof read>>): Record<string, Config> {
  return Object.fromEntries(rows.map(({ id, changes }) => {
    const config: Config = {}
    for (const { path, value } of changes) {
      let at = config
      for (const key of path.slice(0, -1)) at = (at[key] ??= {}) as Config
      at[path.at(-1)!] = value
    }
    return [id, config]
  }))
}

test('a row that DSH switches on or off by a condition is copied while it is on', async () => {
  const copy = await read({ rows: [{ ...set('on', {}, { a: 1 }), disabled: false }, { ...set('off', {}, { a: 1 }), disabled: true }] })
  assert.deepEqual(copy.rows.map(({ id }) => id), ['on'])
})

const PROVIDERS = { mine: { apiKeyEnv: 'MINE_KEY', models: [] }, other: { apiKeyEnv: 'OTHER_KEY' }, account: {} }
const providers = set('llm-pi-ai', {}, { providers: PROVIDERS })
const model = (provider: string, id: string) => set('agent-default-model', { provider: '', model: '' }, { provider, model: id })

test('the providers, the chosen model and only the keys that they name', async () => {
  const copy = await read({
    rows: [providers, model('mine', 'one')], keys: { MINE_KEY: 'a', UNRELATED: 'b' },
    records: { 'llm-pi-ai/other': { kind: 'api-key' }, 'llm-pi-ai/account': { kind: 'grant' }, 'llm-pi-ai/removed': { kind: 'api-key' }, 'fishball-core/token-x': { kind: 'grant' }, 'fishball-core/key': { kind: 'api-key' } },
  })
  assert.deepEqual(settingsOf(copy)['llm-pi-ai'], { providers: PROVIDERS })
  assert.deepEqual([copy.chosen?.provider, copy.chosen?.model], ['mine', 'one'])
  assert.deepEqual(copy.refs, { MINE_KEY: 'a' })
  assert.deepEqual(copy.records, { 'llm-pi-ai/other': { kind: 'api-key' } }, 'no login, no key of a provider that is not there, and nothing of others')
  assert.deepEqual(copy.logins, ['account'])
})

for (const [what, rows] of [['is none', []], ['is blank', [model('', '')]]] as const) {
  test(`the chosen model ${what}: there is none to copy`, async () => { assert.equal((await read({ rows: [...rows] })).chosen, undefined) })
}

for (const id of ['claude', 'claude@opus']) {
  test(`Fishball's agent ${id} as its default model is the same agent there, under the provider's name there`, async () => {
    const { chosen } = await read({ rows: [model('fishball-agents', id)] })
    assert.deepEqual([chosen?.provider, chosen?.model], ['acp', id])
  })
}

test('a key that comes from the environment is not copied', async (t) => {
  process.env.MINE_KEY = 'a'
  t.after(() => { delete process.env.MINE_KEY })
  assert.deepEqual((await read({ rows: [providers], keys: { MINE_KEY: 'a' } })).refs, {})
})

for (const [what, bundle, expected] of [
  ['from npm, in its exact version', plugin('one'), [{ name: 'one', spec: 'one@1.2.3', enabled: true }]],
  ['from npm, with a scope', plugin('@some/one'), [{ name: '@some/one', spec: '@some/one@1.2.3', enabled: true }]],
  ['that is switched off', plugin('one', { enabled: false }), [{ name: 'one', spec: 'one@1.2.3', enabled: false }]],
  ['from a folder', plugin('one', { source: 'link:/some/where', update: undefined }), [{ name: 'one', spec: 'link:/some/where', enabled: true }]],
  ['from Git', plugin('one', { source: 'git+https://example.test/one.git#0123', update: 'git' }), [{ name: 'one', spec: 'git+https://example.test/one.git#0123', enabled: true }]],
  ['of somebody else with a similar name', plugin('my-fishball-theme'), [{ name: 'my-fishball-theme', spec: 'my-fishball-theme@1.2.3', enabled: true }]],
  ['shipped with DSH and switched on', { name: 'extra', optional: true, enabled: true }, [{ name: 'extra', spec: undefined, enabled: true }]],
  ['shipped with DSH and left off', { name: 'extra', optional: true }, []],
  ['that every DSH has', { name: '@deepseek-ai/dsh-base', enabled: true }, []],
  ['of Fishball', plugin('fishball-core'), []], ['of Fishball, as a DSH has it', plugin('dsh-fishball-instance'), []], ['that is the connector', plugin('dsh-agent-connector'), []],
] as [string, Bundle, { name: string, spec: string | undefined, enabled: boolean }[]][]) {
  test(`a plugin ${what}: ${expected.length > 0 ? 'copied' : 'not copied'}`, async () => {
    const { plugins } = await read({ bundles: [bundle] })
    assert.deepEqual(plugins.map(({ name, spec, enabled }) => ({ name, spec, enabled })), expected)
  })
}

test('of a row only what the user has changed', async () => {
  const theme = set('ui-theme', { preference: 'system', size: 'small', colors: { a: 1, b: 2 } }, { preference: 'dark', colors: { a: 1, b: 3 } })
  const untouched: Row = { id: 'quiet', inherited: { a: 1 }, config: { a: 1 } }
  assert.deepEqual(settingsOf(await read({ rows: [theme, untouched] })), { 'ui-theme': { preference: 'dark', colors: { b: 3 } } })
})

test('the settings of a plugin and of MCP servers come with the secrets that they name, in either way, and with no other', async () => {
  const rows = [
    set('their-plugin', { color: 'red' }, { color: 'blue', key: 'PLUGIN_KEY', list: [{ also: 'IN_A_LIST' }] }),
    set('mcp-manager', { servers: {} }, { servers: { docs: { url: 'https://example.test', headers: { A: 'Bearer ${credential:DOCS_TOKEN}', B: '${credential:FIRST}-${credential:SECOND}' } } } }),
  ]
  const copy = await read({ rows, bundles: [plugin('theirs', { rows: ['their-plugin'] })], keys: { PLUGIN_KEY: '1', IN_A_LIST: '2', DOCS_TOKEN: '3', FIRST: '4', SECOND: '5', UNUSED: '6' } })
  assert.deepEqual(copy.refs, { PLUGIN_KEY: '1', IN_A_LIST: '2', DOCS_TOKEN: '3', FIRST: '4', SECOND: '5' })
  assert.deepEqual(settingsOf(copy), {
    'their-plugin': { color: 'blue', key: 'PLUGIN_KEY', list: [{ also: 'IN_A_LIST' }] },
    'mcp-manager': { servers: { docs: { url: 'https://example.test', headers: { A: 'Bearer ${credential:DOCS_TOKEN}', B: '${credential:FIRST}-${credential:SECOND}' } } } },
  })
})

test('rows that the user has written come along, and a file beside the profile is still found', async () => {
  const { added } = await read({ rows: [{ id: 'by-hand', name: 'some-module', config: { a: 1 }, inserted: true }, { id: 'a-file', name: './mine.mjs', inserted: true }] })
  assert.deepEqual(added, [{ id: 'by-hand', name: 'some-module', config: { a: 1 } }, { id: 'a-file', name: resolve(PROFILE, 'mine.mjs'), config: {} }])
})

test('rows that Fishball brings or sets for itself stay, with the secrets that only they name', async () => {
  const copy = await read({
    rows: [set('fishball-board', {}, { key: 'BOARD_KEY' }), set('approvals', { mode: 'ask' }, { mode: 'never', key: 'APPROVAL_KEY' }), set('ui-theme', {}, { preference: 'dark' })],
    bundles: [plugin('fishball-core', { rows: ['fishball-board'], overrides: ['approvals'] })], keys: { BOARD_KEY: 'a', APPROVAL_KEY: 'b' },
  })
  assert.ok(!copy.rows.some(({ id }) => ['fishball-board', 'approvals'].includes(id)))
  assert.deepEqual(settingsOf(copy)['ui-theme'], { preference: 'dark' })
  assert.deepEqual(copy.refs, {})
})

test('nor do the rows of the connector', async () => {
  const copy = await read({ rows: [set('dsh-connector', {}, { url: 'https://example.test', key: 'CONNECTOR_KEY' })], bundles: [plugin('dsh-agent-connector', { rows: ['dsh-connector'] })], keys: { CONNECTOR_KEY: 'a' } })
  assert.deepEqual([copy.rows, copy.refs], [[], {}])
})
