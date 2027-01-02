/** Connecting when core does not get there by itself, and what follows a connection: the plugins of Fishball and the default model. On stand-ins of core and of the local DSH. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { MODELS_ROUTE, type Models } from '../src/contract.ts'
import type { Copy, Plugin } from '../src/host/copy.ts'
import { LocalDsh, type Target } from '../src/host/local-dsh.ts'
import { createRoutes } from '../src/host/routes.ts'

interface Message { op: string, [key: string]: unknown }
interface World {
  /** The attempt that connects. */
  after?: number
  state?: string
  record?: boolean
  agents?: { version?: string, offered?: string }
  /** What the local DSH says that it has taken over. */
  taken?: { isWhole: boolean, left: string[], ended?: string }
  copy?: Partial<Copy>
  /** The local DSH's answer, in place of the usual one. */
  answer?: (message: Message) => unknown
}
const WHOLE = { isWhole: true, left: [] }
const NOTHING_YET = { isWhole: false, left: [] }

function world(t: TestContext, { after = 1, state = 'failed', record = false, agents = {}, taken = WHOLE, copy = {}, answer = () => undefined }: World) {
  const dshHome = mkdtempSync(join(tmpdir(), 'fishball-connect-'))
  t.after(() => rmSync(dshHome, { recursive: true, force: true }))
  const target: Target = { targetId: 't-a', endpointEpoch: 'e-b', url: '', state }
  const seen = { given: [] as string[][], retries: 0, installed: [] as string[], asked: [] as Message[], read: 0, log: [] as string[] }
  const local = new LocalDsh({
    dshHome, entry: 'none', log: (message) => { seen.log.push(message) }, limits: { againMs: 20, connectMs: 600, pollMs: 5, agentsPollMs: 5 },
    copy: async () => { seen.read++; return { from: dshHome, rows: [], added: [], chosen: undefined, refs: {}, records: {}, logins: [], plugins: [], ...copy } },
    targets: {
      list: () => ({ targets: target.url ? [target] : [] }), onChange: () => () => {},
      add: async (url) => { target.url = url; return { ok: true, targetId: target.targetId } },
      setUrl: async () => ({ ok: true }), remove: async () => ({ ok: true }),
      open: async () => { if (++seen.retries === after) target.state = 'connected'; return { ok: true } }, close: () => {},
      agents: async () => ({ ok: true, ...agents }), installAgents: async (id) => { seen.installed.push(id); return { ok: true } },
    },
    secrets: { get: async () => undefined, set: async (...value) => { seen.given.push(value) }, hasRecord: async () => record },
    spawn: () => ({
      up: Promise.resolve(), ended: new Promise(() => {}), gone: new Promise(() => {}), runs: () => true, model: () => 'ok', page: () => undefined, tail: () => '', stop: async () => {},
      ask: async (message) => {
        seen.asked.push(message)
        const usual = { state: taken, pair: { value: 'token', isNew: false }, plugin: { isThere: true, isOver: true } } as Record<string, object>
        return (await answer(message) ?? usual[message.op] ?? {}) as Record<string, unknown>
      },
    }),
  })
  t.after(() => local.close())
  const ops = () => seen.asked.map(({ op }) => op)
  const plugins = () => seen.asked.filter(({ op }) => op === 'plugin').map(({ plugin }) => (plugin as Plugin).name)
  const settled = async () => {
    for (const end = Date.now() + 2_000; local.status().copying; await sleep(5)) if (Date.now() > end) throw new Error('it copies for ever')
    return local.status()
  }
  return { local, seen, dshHome, ops, plugins, settled }
}

test('an attempt that fails is made again', async (t) => {
  const { local, seen } = world(t, { after: 3 })
  await local.start()
  assert.equal(local.status().state, 'running')
  assert.equal(seen.retries, 3)
})

test('core holds a token that it cannot use: it gets the right one', async (t) => {
  const { local, seen } = world(t, { after: 2, state: 'not-set', record: true })
  await local.start()
  assert.equal(local.status().state, 'running')
  assert.deepEqual(seen.given, [['FISHBALL_TARGET_TOKEN_t_a__e_b', 'token']], 'only when the first attempt did not work')
})

test('an attempt under way is left alone, and in the end it says that it did not connect', async (t) => {
  const { local, seen } = world(t, { after: 99, state: 'connecting' })
  await local.start()
  assert.deepEqual([local.status().state, local.status().problem, seen.retries], ['failed', 'connect', 1])
})

for (const [what, agents, installed] of [
  ['older than the one for this DSH', { version: '0.9.1', offered: '0.9.2' }, ['t-a']], ['the right one', { version: '0.9.2' }, []],
  ['not installed', { offered: '0.9.2' }, []], ['not installed, and none fits', {}, []],
] as const) {
  test(`the plugin for external agents is ${what}: ${installed.length > 0 ? 'it follows the new kernel' : 'nothing is installed'}`, async (t) => {
    const { local, seen } = world(t, { after: 1, agents })
    await local.start()
    await new Promise(setImmediate)
    assert.deepEqual(seen.installed, [...installed])
  })
}

const npm = (name: string): Plugin => ({ name, spec: `${name}@1.0.0`, version: '1.0.0', enabled: true })

test('a new one gets the settings before it is paired, and runs while the plugins go in', async (t) => {
  let release = () => {}
  const gate = new Promise<void>((done) => { release = done })
  const { local, ops, plugins, settled } = world(t, { taken: NOTHING_YET, copy: { plugins: [npm('one'), npm('two')] }, answer: async ({ op }) => { if (op === 'plugin') await gate } })
  await local.start()
  assert.deepEqual([local.status().state, local.status().copying, local.status().missing], ['running', true, undefined])
  assert.ok(ops().indexOf('copy') !== -1 && ops().indexOf('copy') < ops().indexOf('pair'), ops().join())
  release()
  const { state, copying, missing } = await settled()
  assert.deepEqual([state, copying, missing], ['running', undefined, undefined])
  assert.deepEqual(plugins(), ['one', 'two'])
})

for (const [what, answer] of [
  ['cannot be installed', () => ({ isThere: false, isOver: true })], ['gets no answer', () => { throw new Error('no answer') }],
] as [string, () => object][]) {
  test(`a plugin that ${what} keeps neither the local DSH nor the next plugin back, and is named`, async (t) => {
    const { local, plugins, settled } = world(t, { taken: NOTHING_YET, copy: { plugins: [npm('bad'), npm('good')] }, answer: ({ op, plugin }) => (op === 'plugin' && (plugin as Plugin).name === 'bad' ? answer() : undefined) })
    await local.start()
    assert.equal(local.status().state, 'running')
    const { state, missing } = await settled()
    assert.deepEqual([state, missing, plugins()], ['running', ['bad'], ['bad', 'good']])
  })
}

test('a plugin that is tried again at the next start is named meanwhile', async (t) => {
  const { local, settled } = world(t, { taken: NOTHING_YET, copy: { plugins: [npm('later')] }, answer: ({ op }) => (op === 'plugin' ? { isThere: false, isOver: false } : undefined) })
  await local.start()
  assert.deepEqual((await settled()).missing, ['later'])
})

test('at the next start only what is left is tried again, and no setting is copied', async (t) => {
  const { local, ops, plugins, settled } = world(t, { taken: { isWhole: true, left: ['two'] }, copy: { plugins: [npm('one'), npm('two'), npm('new')] } })
  await local.start()
  await settled()
  assert.deepEqual([plugins(), ops().includes('copy')], [['two'], false])
})

for (const [what, left, fails, missing] of [
  ['and nothing is left', [], [], ['ended']], ['and the others come', ['good'], [], ['ended']], ['and another one fails', ['bad', 'good'], ['bad'], ['ended', 'bad']],
] as [string, string[], string[], string[]][]) {
  test(`a plugin that ended it the last time is named, ${what}`, async (t) => {
    const { local, plugins, settled } = world(t, {
      taken: { isWhole: true, left, ended: 'ended' }, copy: { plugins: ['ended', 'bad', 'good'].map(npm) },
      answer: ({ op, plugin }) => (op === 'plugin' && fails.includes((plugin as Plugin).name) ? { isThere: false, isOver: true } : undefined),
    })
    await local.start()
    const status = await settled()
    assert.deepEqual([status.state, status.missing?.toSorted(), plugins()], ['running', missing.toSorted(), left])
  })
}

test('what is left and is not in Fishball any more is not installed', async (t) => {
  const { local, plugins, settled } = world(t, { taken: { isWhole: true, left: ['gone'] }, copy: { plugins: [npm('one')] } })
  await local.start()
  const { state } = await settled()
  assert.deepEqual([state, plugins()], ['running', []])
})

test('with everything there nothing is copied again, whatever Fishball has now', async (t) => {
  const { local, seen, ops, plugins } = world(t, { taken: WHOLE, copy: { plugins: [npm('new')], refs: { NEW_KEY: 'sk-new' } } })
  await local.start()
  await local.restart()
  assert.equal(local.status().state, 'running')
  assert.deepEqual([ops().includes('copy'), plugins(), local.status().copying, seen.installed], [false, [], undefined, []])
})

test('no secret of the copy is in the log, also when plugins fail', async (t) => {
  const { local, seen, settled } = world(t, {
    taken: NOTHING_YET, copy: { refs: { A_KEY: 'sk-secret' }, records: { 'llm-pi-ai/x': { kind: 'api-key', key: 'sk-secret' } }, plugins: [npm('bad')] },
    answer: ({ op }) => { if (op === 'plugin') throw new Error('no answer') },
  })
  await local.start()
  await settled()
  assert.ok(seen.log.length > 0)
  assert.doesNotMatch(seen.log.join('\n'), /sk-secret/)
})

const MODELS: Models = { chosen: { provider: 'mine', model: 'one' }, options: [{ provider: 'mine', group: 'Mine', model: 'one', name: 'One' }, { provider: 'acp', model: 'claude', name: 'Claude' }] }
function modelsRoute(local: LocalDsh) {
  const route = createRoutes(local, () => {}).find(({ path }) => path === MODELS_ROUTE)!
  return async (body?: string) => {
    const response = await route.fetch(new Request(`http://127.0.0.1${MODELS_ROUTE}`, body === undefined ? {} : { method: 'POST', body, headers: { 'content-type': 'application/json' } }))
    return { status: response.status, body: await response.json() as Partial<Models> & { ok: boolean } }
  }
}

test('what can be the default model is asked of the local DSH, and a choice is handed to it', async (t) => {
  let { chosen } = MODELS
  const { local } = world(t, { answer: ({ op, provider, model }) => {
    if (op === 'choose') chosen = { provider, model } as Models['chosen']
    return op === 'models' ? { ...MODELS, chosen } : undefined
  } })
  const ask = modelsRoute(local)
  await local.start()
  assert.deepEqual(await ask(), { status: 200, body: { ok: true, ...MODELS } })
  const made = await ask(JSON.stringify({ provider: 'acp', model: 'claude' }))
  assert.deepEqual([made.status, made.body.ok], [200, true])
  assert.deepEqual((await ask()).body.chosen, { provider: 'acp', model: 'claude' })
})

test('a model that it does not take: 409', async (t) => {
  const { local } = world(t, { answer: ({ op }) => { if (op === 'choose') throw new Error('there is no such model') } })
  await local.start()
  assert.equal((await modelsRoute(local)(JSON.stringify({ provider: 'mine', model: 'nope' }))).status, 409)
})

test('a choice while it does not run: 409', async (t) => {
  const { local } = world(t, {})
  assert.equal((await modelsRoute(local)(JSON.stringify({ provider: 'mine', model: 'one' }))).status, 409)
})

for (const body of ['{}', '{"provider":"mine"}', '{"provider":"mine","model":7}', '{"provider":null,"model":"one"}', 'null', 'not JSON']) {
  test(`a choice that is no choice, ${body}: 400, and nothing is changed`, async (t) => {
    const { local, ops } = world(t, {})
    await local.start()
    assert.equal((await modelsRoute(local)(body)).status, 400)
    assert.ok(!ops().includes('choose'))
  })
}
