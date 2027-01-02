/** Runs the built profile in temporary homes, behind a proxy that records every outgoing host, and opens it in Chrome. */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { PROFILE } from '../../../../apps/desktop/src/paths.mjs'
import { BOOT_TIMEOUT_MS, createHome, launchBrowser, startHost } from '../../../../test/browser/host.mjs'

const STEP_TIMEOUT_MS = 10_000
/** On a busy computer DSH has taken over 10 s to send its first model request. */
const ANSWER_TIMEOUT_MS = 40_000
const LOCAL = '127.0.0.1,localhost'
export const MOCK_MODEL = 'mock-model-1'

const listen = (server) => new Promise((done, fail) => {
  server.once('error', fail)
  server.listen(0, '127.0.0.1', () => done(server.address().port))
})
const closeServer = (server) => new Promise((done) => { server.close(done); server.closeAllConnections() })

/** Refuses everything and remembers which hosts were asked for. */
export async function startRecordingProxy() {
  const hosts = []
  const server = createServer((request, response) => {
    hosts.push(new URL(request.url, 'http://unknown').hostname)
    response.writeHead(502).end()
  })
  server.on('connect', (request, socket) => {
    hosts.push(request.url.replace(/:\d+$/, ''))
    socket.on('error', () => {})
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
  })
  const port = await listen(server)
  return { hosts, url: `http://127.0.0.1:${port}`, close: () => closeServer(server) }
}

/** The two OpenAI-compatible routes a chat needs. */
export async function startMockProvider() {
  const requests = []
  const provider = { requests, reply: 'Hello from the mock provider.' }
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    requests.push({ method: request.method, path: request.url, authorization: request.headers.authorization, body })
    if (request.method === 'GET' && request.url.endsWith('/models')) {
      response.setHeader('content-type', 'application/json')
      return response.end(JSON.stringify({ object: 'list', data: [{ id: MOCK_MODEL, object: 'model', owned_by: 'mock' }] }))
    }
    if (request.method !== 'POST' || !request.url.endsWith('/chat/completions')) return response.writeHead(404).end()
    const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({
      id: 'mock-1', object: 'chat.completion.chunk', created: 1, model: MOCK_MODEL, choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end(`${chunk({ role: 'assistant', content: provider.reply })}${chunk({}, 'stop')}data: [DONE]\n\n`)
  })
  const port = await listen(server)
  return Object.assign(provider, { baseUrl: `http://127.0.0.1:${port}/v1`, close: () => closeServer(server) })
}

/** Remembers every visible text and title, however briefly it was there. Runs inside the page. */
function watchForText(patterns) {
  const seen = new Set()
  window.__seen = seen
  const check = () => {
    const text = `${document.title}\n${document.body?.innerText ?? ''}`
    for (const pattern of patterns) if (text.toLowerCase().includes(pattern.toLowerCase())) seen.add(pattern)
    requestAnimationFrame(check)
  }
  check()
}

/**
 * One home, one mock provider and a proxy each for DSH and the browser, all closed when the test ends.
 * `open` starts DSH with the given bundles and loads the page; `close` stops both.
 */
export async function createSession(t, { locale = 'en-US' } = {}) {
  const home = createHome()
  const [mock, hostProxy, pageProxy] = await Promise.all([startMockProvider(), startRecordingProxy(), startRecordingProxy()])
  const pageRequests = []
  let host
  let browser
  const close = async () => {
    await Promise.all([browser?.close(), host?.stop()])
    browser = host = undefined
  }
  t.after(async () => {
    await close()
    await Promise.all([mock.close(), hostProxy.close(), pageProxy.close()])
    home.remove()
  })
  return {
    mock,
    dshHome: home.dshHome,
    /** DSH saves a setting after the page shows it. Resolves once the profile's own patch file matches. */
    async waitForSaved(pattern) {
      const file = join(home.dshHome, 'profiles', PROFILE, 'cordis.patch.yml')
      for (const end = Date.now() + STEP_TIMEOUT_MS; Date.now() < end; await sleep(100)) {
        if (existsSync(file) && pattern.test(readFileSync(file, 'utf8'))) return
      }
      throw new Error(`not saved: ${pattern}`)
    },
    /** Outgoing hosts: by DSH, by the page itself, and by the whole browser, which adds Chrome's own calls to Google. */
    hosts: { dsh: hostProxy.hosts, page: pageRequests, browser: pageProxy.hosts },
    close,
    async open({ watch = [], without, env, colorScheme = 'light' } = {}) {
      await close() // A failed step may have left them running.
      const proxied = { HTTP_PROXY: hostProxy.url, HTTPS_PROXY: hostProxy.url, NO_PROXY: LOCAL }
      const starting = [
        startHost(home, { without, env: { ...proxied, ...env } }),
        launchBrowser({ proxy: { server: pageProxy.url, bypass: LOCAL } }),
      ]
      const results = await Promise.allSettled(starting)
      host = results[0].value
      browser = results[1].value
      for (const result of results) if (result.status === 'rejected') throw result.reason
      const page = await (await browser.newContext({ locale, colorScheme, viewport: { width: 1280, height: 850 } })).newPage()
      page.setDefaultTimeout(STEP_TIMEOUT_MS)
      await page.addInitScript(watchForText, watch)
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('request', (request) => {
        const { protocol, hostname } = new URL(request.url())
        if (protocol.startsWith('http') && hostname !== '127.0.0.1') pageRequests.push(hostname)
      })
      await page.goto(host.url, { timeout: BOOT_TIMEOUT_MS })
      // fishball-page opens the chat by itself once it is ready, so clicks before that are lost.
      await page.getByRole('textbox').first().waitFor()
      return { page, errors, seen: () => page.evaluate(() => [...window.__seen]) }
    },
  }
}

export const button = (page, name) => page.getByRole('button', { name, exact: true })
export const tag = (page) => page.locator('[data-fishball-logo-tag]')

/** Fishball's guide, which opens by itself in a new profile. Its Skip leads to the last page, where the button with the same mark closes it. */
export async function skipGuide(page) {
  const skip = '[data-fishball-guide-skip]'
  await page.locator(skip).click()
  await page.locator(`[data-fishball-guide-name=unready] ${skip}, [data-fishball-guide-name=say] ${skip}`).click()
  // All swim home first.
  await page.locator('[data-fishball-guide-phase]').waitFor({ state: 'detached' })
}

export async function addMockProvider(page, mock) {
  await button(page, 'Settings').click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await button(settings, 'Models').click()
  await settings.getByText('Add model provider').click()
  await settings.getByRole('tab', { name: 'Custom model API' }).click()
  await settings.getByLabel('Provider ID').fill('mock-provider')
  await settings.getByLabel('Display name').fill('Mock Provider')
  await settings.getByLabel('Base URL').last().fill(mock.baseUrl)
  await settings.getByLabel('API key').last().fill('synthetic-key')
  await settings.getByRole('button', { name: 'Fetch available models' }).last().click()
  await button(page, 'Update list').click()
  await button(page, 'Create provider').click()
  await settings.getByText('Mock Provider').waitFor()
  await settings.getByRole('button', { name: 'Close' }).click()
}

export async function selectMockModel(page, session) {
  await button(page, 'Fishball settings').click()
  const model = page.locator('[data-settings-model="fb.model"]')
  await model.locator('option', { hasText: MOCK_MODEL }).waitFor({ state: 'attached' })
  assert.deepEqual(await model.locator('option').allInnerTexts(), ["This DSH's default model", `Mock Provider / ${MOCK_MODEL}`], 'no DeepSeek model is offered')
  assert.equal(await model.inputValue(), '', 'nothing is preselected')
  await model.selectOption({ index: 1 })
  await session.waitForSaved(/provider: mock-provider/)
  await button(page, 'Fishball').last().click()
}

/** Sends a message and waits for the answer to it. The answer is new each time, as old chats are shown again. */
export async function chat(page, mock, text) {
  mock.reply = `Mock answer to: ${text}`
  const box = page.getByRole('textbox').last()
  await box.fill(text)
  await box.press('Enter')
  await page.locator('p', { hasText: mock.reply }).filter({ visible: true }).first().waitFor({ timeout: ANSWER_TIMEOUT_MS })
  assert.ok(mock.requests.some(({ path, authorization, body }) =>
    path === '/v1/chat/completions' && authorization === 'Bearer synthetic-key' && body.includes(text)), 'the mock provider got the message')
}
