/**
 * Runs the packaged app with the kernel from `npm run package:kernel` in a new HOME with a mock model on this computer, so that cards are filed by
 * fishball-core's own tools. Used by `real-cards.mjs` and `test/app`; `npm test` does not run it.
 */
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { FIXTURE_HOME } from '@fishball-desktop/contract/fixtures'
import { appPaths, PRODUCT_NAME } from '../../../apps/desktop/src/paths.mjs'
import { APP_BUNDLE } from '../../../scripts/lib/app.mjs'
import { endTree, track } from '../../../scripts/lib/cleanup.mjs'
import { giveKernel } from '../../../scripts/lib/kernel-registry.mjs'

/** A registry that nobody answers for, so that no test downloads a new kernel by the way. `test/upgrade` has its own. */
export const NO_UPDATES = { FISHBALL_REGISTRY: 'http://127.0.0.1:9' }

export async function waitFor(what, condition, timeout = 30_000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(100)) {
    const value = await condition()
    if (value) return value
  }
  throw new Error(`timed out: ${what}`)
}

/** The last thing that the page was told about the board. */
export const board = (app) => app.inPage(`return await new Promise((done) => {
  const source = new EventSource('/api/fishball/page/events')
  const timer = setTimeout(() => { source.close(); done(null) }, 5000)
  source.onmessage = ({ data }) => { const { frame } = JSON.parse(data); if (frame?.board?.projects) { clearTimeout(timer); source.close(); done(frame.board) } }
})`)

/**
 * An OpenAI-compatible model that answers with the prepared calls, and else with text. A call `{ tool, args, without, then }` goes to the first
 * session with a new user message that has that tool, and does not have the one named by `without`. `then` gets the call's result and
 * returns the next call of the same session. Main has `taskboard_project_message`, and the session of a project does not.
 */
async function mockModel() {
  const turns = []
  const requests = []
  const sent = new Map()
  let gate = Promise.resolve()
  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    if (request.method !== 'POST') return response.end(JSON.stringify({ data: [{ id: 'mock-1' }] }))
    requests.push(text)
    const { messages, tools = [], stream } = JSON.parse(text)
    // DSH can put a message of its own after a result.
    const last = messages.findLast(({ role, tool_call_id: id }) => role === 'tool' && sent.has(id))
    const names = new Set(tools.map((tool) => tool.function.name))
    await gate
    let turn
    if (last) {
      const done = sent.get(last.tool_call_id)
      sent.delete(last.tool_call_id)
      const result = typeof last.content === 'string' ? last.content : last.content?.map((part) => part.text ?? '').join('')
      done?.finish?.(result)
      turn = done?.then?.(result)
    } else {
      // Titles and the like are asked for without Fishball's tools.
      const at = turns.findIndex((item) => names.has(item.tool) && !names.has(item.without))
      if (at !== -1) [turn] = turns.splice(at, 1)
    }
    const id = `call_${requests.length}_${Date.now()}`
    if (turn) sent.set(id, turn)
    const delta = turn
      ? { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name: turn.tool, arguments: JSON.stringify(turn.args) } }] }
      : { role: 'assistant', content: 'Synthetic reply.' }
    const base = { id: 'mock', object: 'chat.completion.chunk', created: 1, model: 'mock-1' }
    const finish = turn ? 'tool_calls' : 'stop'
    if (!stream) return response.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: delta, finish_reason: finish }], usage: {} }))
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: finish }]) response.write(`data: ${JSON.stringify({ ...base, choices: [choice] })}\n\n`)
    response.end(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`, requests,
    /** Prepares a call. Resolves with its result. */
    next: (turn) => new Promise((finish) => { turns.push({ ...turn, finish }) }),
    /** Holds every answer back until the returned function is called. */
    hold() { let release; gate = new Promise((done) => { release = done }); return release },
    close: () => { server.closeAllConnections(); server.close() },
  }
}

async function debugSocket(url) {
  const socket = new WebSocket(url)
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error('no debugging connection')) })
  const replies = new Map()
  socket.onmessage = ({ data }) => { const { id, ...reply } = JSON.parse(data); replies.get(id)?.(reply); replies.delete(id) }
  let last = 0
  const send = (method, params = {}) => new Promise((done) => { const id = ++last; replies.set(id, done); socket.send(JSON.stringify({ id, method, params })) })
  return {
    send,
    async evaluate(expression) {
      const { result, error } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
      if (error || result.exceptionDetails) throw new Error(error?.message ?? result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
      return result.result.value
    },
    close: () => socket.close(),
  }
}

/** A new HOME that holds nothing but the synthetic transcripts of all four agents. */
function newHome() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-cards-')))
  cpSync(FIXTURE_HOME, home, { recursive: true })
  return home
}

/** @param {object} [options] `firstRun` leaves out the model and settings, as for a new user, who gets Fishball's guide; `patch` adds to the user's patch and `files` to its folder; `args` and `env` go to the app; `bundle` is another copy of it. `kernel` false leaves the home without one, as at the first start */
export async function startApp({ language = 'en-US', home = newHome(), bundles, firstRun = false, patch = '', files = {}, args = [], env = {}, bundle = APP_BUNDLE, kernel = true } = {}) {
  const paths = appPaths({ HOME: home })
  if (kernel && !existsSync(paths.runtimes)) await giveKernel(paths)
  const model = await mockModel()
  const profile = join(paths.dshHome, 'profiles/fishball')
  mkdirSync(profile, { recursive: true })
  if (!firstRun) writeFileSync(join(profile, 'cordis.patch.yml'), `- insert:
    - id: llm-pi-ai-mock
      name: '@deepseek-ai/dsh-llm-pi-ai/provider'
      config: { provider: mock, displayName: Mock, apiKeyEnv: MOCK_API_KEY, api: openai-completions, baseURL: '${model.url}', models: [{ id: mock-1, contextWindow: 200000 }] }
- id: agent-default-model
  config: { provider: mock, model: mock-1 }
- id: ui-settings-general
  config: { welcomeNoticeVersion: '2026-09-28.1' }
- id: fishball-core
  config: { guideDone: true }
${patch}`)
  for (const [file, content] of Object.entries(files)) writeFileSync(join(profile, file), content)
  if (bundles) writeFileSync(join(profile, 'package.json'), JSON.stringify(bundles))
  const child = spawn(join(bundle, 'Contents/MacOS', PRODUCT_NAME), ['--remote-debugging-port=0', '--inspect=127.0.0.1:0', ...process.platform === 'darwin' ? ['-AppleLanguages', `(${language})`] : [`--lang=${language}`], ...args], {
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: process.env.TMPDIR ?? tmpdir(), HOME: home, DSH_AGENTS_HOME: join(home, 'agents'), MOCK_API_KEY: 'mock', ...NO_UPDATES, ...env },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  track(child.pid, home)
  const exited = new Promise((done) => child.once('exit', done))
  let output = ''
  child.stderr.on('data', (chunk) => { output += chunk })
  const app = {
    home, paths, model, child, log: () => output,
    hostLog: () => (existsSync(paths.hostLog) ? readFileSync(paths.hostLog, 'utf8') : ''),
    /** For what comes before there is a page of Fishball. */
    async connectMain() {
      app.main ??= await debugSocket(await waitFor('main process', () => /ws:\/\/127\S+/.exec(output)?.[0], 90_000))
      return app
    },
    async connect() {
      await app.connectMain()
      app.page?.close()
      const portFile = join(paths.userData, 'DevToolsActivePort')
      const target = await waitFor('page', async () => {
        if (!existsSync(portFile)) return undefined
        const targets = await fetch(`http://127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0]}/json/list`).then((response) => response.json(), () => [])
        return targets.find((item) => item.type === 'page' && item.url.startsWith('http://127.0.0.1:'))
      }, 60_000)
      app.page = await debugSocket(target.webSocketDebuggerUrl)
      return app
    },
    /** Runs in the main process, with Electron's API as `electron`. */
    inMain: (source) => app.main.evaluate(`(async (electron) => { ${source} })(process.getBuiltinModule('module').createRequire(${JSON.stringify(join(bundle, 'Contents/Resources/app/src/main.mjs'))})('electron'))`),
    inPage: (source) => app.page.evaluate(`(async () => { ${source} })()`),
    ready: () => waitFor('Fishball is ready', () => app.inPage(`return document.documentElement?.hasAttribute('data-fishball-session') && !!document.querySelector('[data-composer-input]')`), 60_000),
    /** What macOS holds in Notification Center for this app. */
    delivered: () => app.inMain(`return (await electron.Notification.getHistory()).map(({ id, title, body }) => ({ id, title, body }))`),
    /** A chat message. Main answers it with the call, or without one only with a reply. */
    async say(turn) {
      const called = turn && model.next(turn)
      await app.inPage(`document.querySelector('[data-composer-input]').focus()`)
      await app.page.send('Input.insertText', { text: 'Synthetic message' })
      await sleep(150)
      await app.inPage(`const card = document.querySelector('[data-composer-card]'); [...card.lastElementChild.querySelectorAll('button')].at(-1).click()`)
      return {
        async result() {
          const result = await Promise.race([called, sleep(30_000, undefined, { ref: false })])
          if (result === undefined) throw new Error(`timed out: ${turn.tool}`)
          return result
        },
      }
    },
    async stop({ keep = false } = {}) {
      app.page?.close(); app.main?.close()
      if (child.exitCode === null && child.signalCode === null) {
        try { execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${child.pid}).terminate`]) } catch { /* ended below */ }
        await Promise.race([exited, sleep(15_000)])
        if (child.exitCode === null && child.signalCode === null) await endTree(child.pid, 2_000)
      }
      model.close()
      if (!keep) rmSync(home, { recursive: true, force: true, maxRetries: 5 })
    },
  }
  return app
}

/** Every project and task needs one. */
export const BRIEF = { goal: 'Synthetic goal', criteria: 'Synthetic criterion', background: 'Synthetic background' }
export const createProject = (name, more) => ({ tool: 'taskboard_project', args: { action: 'create', name, ...BRIEF, ...more } })
