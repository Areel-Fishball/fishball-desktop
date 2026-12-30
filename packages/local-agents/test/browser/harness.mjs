/**
 * Runs the built viewer in Chrome on a real DSH host, in temporary homes, next to fishball-core.
 * Tests can replace our three routes, and nothing else: the browser's calls to them then go to a mock.
 */
import { createServer } from 'node:http'
import { BOOT_TIMEOUT_MS, createHome, launchBrowser, startHost } from '../../../../test/browser/host.mjs'

const STEP_TIMEOUT_MS = 10_000
const PREFIX = '/api/local-agents/'

const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)))

/** Stands in for every site on the internet. Hostile content must never reach it. */
async function startCanary() {
  const hits = []
  const server = createServer((request, response) => {
    hits.push(`${request.headers.host}${request.url}`)
    response.end('canary')
  })
  server.on('connection', (socket) => socket.unref())
  return { port: await listen(server), hits, stop: () => server.close() }
}

/** The three routes. A test sets `sessions` and `messages`, or replaces a handler to delay or fail. */
export class MockRoutes {
  sessions = []
  /** @type {Map<string, object[]>} */
  messages = new Map()
  pageSize = 100
  /** Open event streams, by session key. @type {Map<string, Set<import('node:http').ServerResponse>>} */
  streams = new Map()
  requests = []
  /** Return true when the request was answered here. @type {(route: string, query: URLSearchParams, response: import('node:http').ServerResponse) => unknown} */
  intercept = () => false

  async start() {
    this.server = createServer(async (request, response) => {
      const { pathname, searchParams: query } = new URL(request.url, 'http://mock')
      const route = pathname.slice(PREFIX.length)
      this.requests.push({ route, ...Object.fromEntries(query) })
      if (await this.intercept(route, query, response)) return
      if (route === 'sessions') this.answer(response, this.sessionPage(query))
      else if (!this.messages.has(query.get('key'))) this.answer(response, { code: 'NOT_FOUND' }, 404)
      else if (route === 'messages') this.answer(response, this.messagePage(query))
      else this.openStream(query.get('key'), Number(query.get('tail')), response)
    })
    this.port = await listen(this.server)
    return this
  }

  answer(response, body, status = 200) {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    response.end(JSON.stringify(body))
  }

  page(items, end) {
    const start = Math.max(0, end - this.pageSize)
    return { items: items.slice(start, end), start }
  }

  sessionPage(query) {
    const needle = (query.get('q') ?? '').toLowerCase()
    const found = this.sessions.filter((session) =>
      (!query.get('agent') || session.agent === query.get('agent')) && `${session.title}\n${session.cwd ?? ''}`.toLowerCase().includes(needle))
    const from = Number(query.get('cursor') ?? 0)
    const next = from + this.pageSize
    return { sessions: found.slice(from, next), ...(next < found.length ? { cursor: String(next) } : {}) }
  }

  messagePage(query) {
    const all = this.messages.get(query.get('key'))
    const end = Number(query.get('before') ?? all.length)
    const start = Math.max(0, end - this.pageSize)
    return { messages: all.slice(start, end), ...(start > 0 ? { before: String(start) } : {}), tail: String(all.length) }
  }

  openStream(key, tail, response) {
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    // Ask the browser to reconnect quickly, so tests do not wait for its default of some seconds.
    response.write('retry: 100\n\n')
    for (const message of this.messages.get(key).slice(tail)) response.write(`data: ${JSON.stringify(message)}\n\n`)
    const streams = this.streams.get(key) ?? new Set()
    this.streams.set(key, streams.add(response))
    response.on('close', () => streams.delete(response))
  }

  /** Add or replace a message in the session, and send it to whoever follows. */
  push(key, message) {
    const all = this.messages.get(key)
    const at = all.findIndex((candidate) => candidate.id === message.id)
    if (at < 0) all.push(message)
    else all[at] = message
    for (const stream of this.streams.get(key) ?? []) stream.write(`data: ${JSON.stringify(message)}\n\n`)
  }

  /** Report a broken adapter, as the host does before it ends the stream. */
  fail(key) {
    for (const stream of this.streams.get(key) ?? []) stream.end('event: failure\ndata: {"code":"INTERNAL"}\n\n')
  }

  /** Break the open streams, as a network failure would. */
  drop(key) {
    for (const stream of this.streams.get(key) ?? []) stream.destroy()
  }

  stop() {
    this.server.closeAllConnections()
    this.server.close()
  }
}

export async function startHarness() {
  const home = createHome()
  const canary = await startCanary()
  const host = await startHost(home)
  const { origin } = new URL(host.url)
  const browser = await launchBrowser({
    // Every name leads to the canary, so nothing leaves this computer and any attempt is counted.
    args: [`--host-resolver-rules=MAP * 127.0.0.1:${canary.port}, EXCLUDE 127.0.0.1`, '--no-proxy-server'],
  })
  return {
    canary,
    home: home.home,
    /** Open the panel in its own browser profile. Without `routes`, the host's own routes answer. */
    async open({ routes, width = 1280, height = 800, locale = 'en-US', colorScheme = 'light' }) {
      const context = await browser.newContext({ viewport: { width: 1280, height }, locale, colorScheme, serviceWorkers: 'block' })
      context.setDefaultTimeout(STEP_TIMEOUT_MS)
      const external = []
      const errors = []
      context.on('request', (request) => {
        const { protocol, origin: target } = new URL(request.url())
        if (target !== origin && !['data:', 'blob:'].includes(protocol)) external.push(request.url())
      })
      if (routes) await context.route(`${origin}${PREFIX}**`, (route) => {
        const url = new URL(route.request().url())
        return route.continue({ url: `http://127.0.0.1:${routes.port}${url.pathname}${url.search}` })
      })
      const page = await context.newPage()
      page.on('pageerror', (error) => errors.push(error.message))
      // The first page of a new host takes longest.
      await page.goto(host.url, { timeout: BOOT_TIMEOUT_MS })
      // DSH opens its start page a moment after loading, which would replace a panel opened before that.
      await page.locator('[data-conversation-scroll]').waitFor()
      await page.getByRole('button', { name: /^(Local Agents|本地智能体)$/ }).click()
      await page.locator('[data-fishball-local-agents]').waitFor()
      // DSH hides its sidebar in a narrow window, so open the panel first.
      await page.setViewportSize({ width, height })
      return { context, page, external, errors }
    },
    async stop() {
      await browser.close()
      canary.stop()
      await host.stop()
      home.remove()
    },
  }
}
