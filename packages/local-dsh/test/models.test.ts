/** What a new local DSH copies of Fishball's models. The rest of the plugin is tested with a real DSH in test/local-dsh. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readModels } from '../src/host/models.ts'

const PROVIDERS = { providers: { mine: { apiKeyEnv: 'MINE_KEY', models: [] }, other: { apiKeyEnv: 'OTHER_KEY' }, bad: { apiKeyEnv: 7 } } }
const fishball = ({ model, keys = {}, records = {} }: { model?: object, keys?: Record<string, string>, records?: Record<string, { kind: string }> }) => ({
  settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers: { ...PROVIDERS.providers, mine: { ...PROVIDERS.providers.mine, aDefault: 1 } } }, user: PROVIDERS }, ...model ? [{ ns: 'agent-default-model', value: model }] : [], { ns: 'fishball-core', value: { secret: 'not for it' } }] },
  credentials: {
    resolve: async (ref: string) => { const value = keys[String(ref)]; return value === undefined ? undefined : { value } },
    listRecords: async () => Object.entries(records).map(([key, { kind }]) => ({ key, kind })),
    readRecord: async (key: string) => records[key],
  },
}) as unknown as Parameters<typeof readModels>[0]

test('the providers, the chosen model and only the keys that they name', async () => {
  const { providers, chosen, refs, records, logins } = await readModels(fishball({
    model: { provider: 'mine', model: 'one' }, keys: { MINE_KEY: 'a', UNRELATED: 'b' },
    records: { 'llm-pi-ai/other': { kind: 'api-key' }, 'llm-pi-ai/bad': { kind: 'grant' }, 'llm-pi-ai/removed': { kind: 'api-key' }, 'fishball-core/token-x': { kind: 'grant' } },
  }))
  assert.deepEqual([providers, chosen], [PROVIDERS.providers, { provider: 'mine', model: 'one' }])
  assert.deepEqual(refs, { MINE_KEY: 'a' })
  assert.deepEqual(records, { 'llm-pi-ai/other': { kind: 'api-key' } }, 'no login, no key of a provider that is not there, and nothing of others')
  assert.deepEqual(logins, ['bad'])
})

test('without a chosen model there is none to copy', async () => { assert.equal((await readModels(fishball({}))).chosen, undefined) })

test('a key that comes from the environment is not copied', async (t) => {
  process.env.MINE_KEY = 'a'
  t.after(() => { delete process.env.MINE_KEY })
  assert.deepEqual((await readModels(fishball({ keys: { MINE_KEY: 'a' } }))).refs, {})
})
