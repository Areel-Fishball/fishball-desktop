import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AGENT_KINDS, ROUTES, UnknownSessionError, type Adapter, type AgentKind, type MessagePage, type SessionsResponse, type SessionSummary } from '@fishball-desktop/contract'
import { FIXTURE_HOME } from '@fishball-desktop/contract/fixtures'
import { createAdapters } from '../src/host/adapters/registry.ts'
import { BadRequestError } from '../src/host/responses.ts'
import { createRoutes } from '../src/host/routes.ts'
import { SessionIndex } from '../src/host/session-index.ts'
import { listAll } from './helpers.ts'

const HOME = '/nonexistent-home'

function fake(kind: AgentKind, count: number, overrides: Partial<Adapter> = {}): Adapter {
  const sessions = Array.from({ length: count }, (_, n): SessionSummary => ({
    key: `${kind}:${n}`, agent: kind, nativeId: `${kind}-native-${n}`, title: `Session ${n}`, cwd: `/work/${kind}`, updatedAt: Math.floor(n / 3), status: 'idle',
  }))
  return {
    kind,
    roots: () => [],
    async *list() { yield* sessions },
    async read(key, { before }) {
      if (!sessions.some((session) => session.key === key)) throw new UnknownSessionError()
      if (before === 'bad') throw new BadRequestError()
      return { messages: [], tail: 'end' }
    },
    async *follow() {},
    ...overrides,
  }
}

const client = (adapters: Adapter[], options?: ConstructorParameters<typeof SessionIndex>[1]) => {
  const routes = createRoutes(new SessionIndex(adapters, options))
  const get = (path: string, query: Record<string, string> = {}) => routes.find((route) => route.path === path)!.fetch(new Request(`http://host${path}?${new URLSearchParams(query)}`))
  return { get, list: async (query?: Record<string, string>) => (await (await get(ROUTES.sessions, query)).json()) as SessionsResponse }
}

test('the registry has one adapter per agent, rooted in the given home', () => {
  const adapters = createAdapters({ home: HOME })
  assert.deepEqual(adapters.map((adapter) => adapter.kind), [...AGENT_KINDS])
  for (const root of adapters.flatMap((adapter) => adapter.roots())) assert.ok(root.startsWith(HOME))
})

test('sessions of all agents are merged, newest first, and paged without gaps or repeats', async () => {
  const { list } = client([fake('codex', 130), fake('dsh', 130)])
  const seen: SessionSummary[] = []
  let cursor: string | undefined
  do {
    const page = await list(cursor ? { cursor } : {})
    assert.ok(page.sessions.length <= 100)
    seen.push(...page.sessions)
    cursor = page.cursor
  } while (cursor)
  assert.equal(new Set(seen.map(({ key }) => key)).size, 260)
  assert.equal(seen.length, 260)
  assert.deepEqual(seen.map(({ updatedAt }) => updatedAt), seen.map(({ updatedAt }) => updatedAt).sort((a, b) => b - a))
})

test('sessions are filtered by agent, and searched by title, folder and id', async () => {
  const { get, list } = client([fake('codex', 12), fake('dsh', 12)])
  assert.ok((await list({ agent: 'codex' })).sessions.every(({ agent }) => agent === 'codex'))
  assert.equal((await list({ q: ' SESSION 11 ' })).sessions.length, 2)
  assert.equal((await list({ q: '/work/DSH' })).sessions.length, 12)
  assert.equal((await list({ q: 'codex-native-7' })).sessions.length, 1)
  assert.equal((await list({ q: 'no such title' })).sessions.length, 0)
  assert.equal((await get(ROUTES.sessions, { agent: 'other' })).status, 400)
  assert.equal((await get(ROUTES.sessions, { cursor: '/etc/passwd' })).status, 400)
})

test('one failing or stuck agent does not hide the others', async () => {
  const failing = fake('codex', 1, { list: () => { throw new Error('/secret/path') } })
  const stuck = fake('antigravity', 1, { async *list() { await new Promise(() => undefined) } })
  const { list } = client([failing, stuck, fake('dsh', 2)], { patience: 50 })
  assert.equal((await list()).sessions.length, 2)
})

test('a slow first scan answers with what it has, goes on once, and is then complete', async () => {
  const finish = Promise.withResolvers<void>()
  const [first, ...others] = await listAll(fake('dsh', 5))
  let scans = 0
  const slow = fake('dsh', 5, { async *list() { scans++; yield first!; await finish.promise; yield* others } })
  const { list } = client([slow, fake('codex', 2)], { patience: 50 })
  assert.equal((await list()).sessions.length, 3)
  assert.equal((await list()).sessions.length, 3)
  finish.resolve()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal((await list()).sessions.length, 7)
  assert.equal(scans, 1)
})

test('all four adapters read the fixtures, and an empty home gives an empty list', async () => {
  const { sessions } = await client(createAdapters({ home: FIXTURE_HOME })).list()
  assert.deepEqual([...new Set(sessions.map(({ agent }) => agent))].sort(), [...AGENT_KINDS].sort())
  assert.deepEqual(await client(createAdapters({ home: HOME })).list(), { sessions: [] })
})

test('messages are read by key', async () => {
  const { get } = client([fake('codex', 1)])
  const response = await get(ROUTES.messages, { key: 'codex:0' })
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(((await response.json()) as MessagePage).tail, 'end')
  assert.equal((await get(ROUTES.messages)).status, 400)
  assert.equal((await get(ROUTES.messages, { key: 'codex:0', before: 'bad' })).status, 400)
  assert.equal((await get(ROUTES.messages, { key: 'codex:missing' })).status, 404)
  assert.equal((await get(ROUTES.messages, { key: 'other:x' })).status, 404)
})

test('an adapter failure does not leak its message', async () => {
  const { get } = client([fake('codex', 1, { read: () => Promise.reject(new Error('/secret/path')) })])
  const response = await get(ROUTES.messages, { key: 'codex:0' })
  assert.equal(response.status, 500)
  assert.deepEqual(await response.json(), { code: 'INTERNAL' })
})
