/** Connecting when core does not get there by itself, on stand-ins of core and of the local DSH. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { LocalDsh, type Target } from '../src/host/local-dsh.ts'

function world(t: TestContext, { after, state = 'failed', record = false }: { after: number, state?: string, record?: boolean }) {
  const dshHome = mkdtempSync(join(tmpdir(), 'fishball-connect-'))
  t.after(() => rmSync(dshHome, { recursive: true, force: true }))
  const target: Target = { targetId: 't-a', endpointEpoch: 'e-b', url: '', state }
  const seen = { given: [] as string[][], retries: 0 }
  const local = new LocalDsh({
    dshHome, entry: 'none', log: () => {}, limits: { againMs: 20, connectMs: 600, pollMs: 5 },
    models: async () => ({ providers: {}, chosen: undefined, refs: {}, records: {}, logins: [] }),
    targets: {
      list: () => ({ targets: target.url ? [target] : [] }), onChange: () => () => {},
      add: async (url) => { target.url = url; return { ok: true, targetId: target.targetId } },
      setUrl: async () => ({ ok: true }), remove: async () => ({ ok: true }),
      open: async () => { if (++seen.retries === after) target.state = 'connected'; return { ok: true } }, close: () => {},
    },
    secrets: { get: async () => undefined, set: async (...value) => { seen.given.push(value) }, hasRecord: async () => record },
    spawn: () => ({
      up: Promise.resolve(), ended: new Promise(() => {}), gone: new Promise(() => {}), runs: () => true, model: () => 'ok', page: () => undefined, tail: () => '', stop: async () => {},
      ask: async ({ op }) => (op === 'pair' ? { value: 'token', isNew: false } : {}),
    }),
  })
  t.after(() => local.close())
  return { local, seen }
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
