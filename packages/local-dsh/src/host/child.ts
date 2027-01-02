/** The process of the local DSH: starts it, asks it over IPC, and ends it. */
import { spawn, type ChildProcess } from 'node:child_process'
import { createWriteStream, existsSync, renameSync, rmSync } from 'node:fs'
import { createInterface } from 'node:readline'
import type { Model } from '../contract.ts'

/** kernel/lifetime.mjs */
const STOP = 'fishball-stop'
/** DSH ends itself after 5 s at the latest. */
const STOP_TIMEOUT_MS = 8_000
const ANSWER_TIMEOUT_MS = 30_000
const URL_LINE = /http:\/\/127\.0\.0\.1:(\d+)\/\?token=\S+/
const TAIL = 40
const LAST_WORDS_MS = 100
const LATE_MS = 15_000

/** The login token opens the whole DSH, so it never reaches the log. */
export const redact = (line: string): string => line.replace(/(token=)[^\s&"'<>]+/gi, '$1[hidden]')

export interface ChildOptions {
  entry: string
  home: string
  port: number
  log: string
  env?: NodeJS.ProcessEnv
}

export interface Child {
  /** Resolves once its plugins run and it listens on its port, so that whoever answers there is this one. Rejects when it ends before. */
  up: Promise<void>
  /** Whether its process is there. */
  runs(): boolean
  /** As soon as it is gone. */
  gone: Promise<void>
  /** How it ended, with its last words. Never rejects. */
  ended: Promise<string>
  ask(message: { op: string, [key: string]: unknown }, limitMs?: number): Promise<Record<string, unknown>>
  /** Whether it has a model that it can use. It says so itself, also when that changes. */
  model(): Model | undefined
  /** The address that logs in to its page. */
  page(): string | undefined
  /** Its last lines, for finding out why it ended. */
  tail(): string
  stop(): Promise<void>
}

export function startChild({ entry, home, port, log, env = process.env }: ChildOptions): Child {
  const { NODE_OPTIONS: _ignored, ...inherited } = env
  try {
    if (existsSync(log)) {
      rmSync(`${log}.previous`, { force: true })
      renameSync(log, `${log}.previous`)
    }
  } catch { /* the old log stays */ }
  const file = createWriteStream(log, { mode: 0o600 })
  // A full disk must not end Fishball.
  file.on('error', () => {})
  const child: ChildProcess = spawn(process.execPath, [
    entry, '--no-open', '--host', '127.0.0.1', '--port', String(port),
  ], {
    // DSH reads a `.env` file in its working folder.
    cwd: home,
    env: { ...inherited, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  })
  const lines: string[] = []
  let page: string | undefined
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream! }).on('line', (line) => {
      const address = stream === child.stdout ? URL_LINE.exec(line) : undefined
      if (address && !page) {
        page = address[0]
        if (Number(address[1]) !== port) notUp(new Error(`EADDRINUSE: it listens on ${address[1]} instead of ${port}`))
        listens()
        // Its page answers, so all plugins that can run do run.
        setTimeout(() => notUp(new Error('its connector did not start')), LATE_MS).unref()
      }
      const safe = redact(line)
      file.write(safe + '\n')
      lines.push(safe)
      if (lines.length > TAIL) lines.shift()
    })
  }
  const ended = new Promise<string>((done) => {
    child.once('error', (error: NodeJS.ErrnoException) => done(error.code ?? 'error'))
    // A moment for its last words. `close` would also wait for whatever it has started and left.
    child.once('exit', (code, signal) => { setTimeout(() => done(signal ?? `code ${code}`), LAST_WORDS_MS) })
  })
  const gone = new Promise<void>((done) => { child.once('error', () => done()); child.once('exit', () => done()) })
  void ended.then(() => file.end())

  const waiting = new Map<number, (answer: { ok: boolean, value?: Record<string, unknown>, message?: string }) => void>()
  let asked = 0
  let model: Model | undefined
  let notUp: (error: Error) => void
  let listens: () => void
  const listening = new Promise<void>((done) => { listens = done })
  const up = new Promise<void>((done, fail) => {
    notUp = fail
    child.on('message', (message: { op?: string, model?: Model, re?: number, ok: boolean }) => {
      if (message.op === 'up') { void listening.then(done); return }
      if (message.op === 'model') { model = message.model; return }
      if (message.re !== undefined) waiting.get(message.re)?.(message)
    })
    void ended.then((how) => fail(new Error(`the local DSH ended (${how}) before it was ready`)))
  })
  up.catch(() => {})

  const isGone = () => child.exitCode !== null || child.signalCode !== null || child.pid === undefined
  let stopping: Promise<void> | undefined
  return {
    up, ended, gone,
    runs: () => !isGone(),
    model: () => model,
    page: () => page,
    tail: () => lines.join('\n'),
    ask: (message, limitMs = ANSWER_TIMEOUT_MS) => new Promise((done, fail) => {
      const id = ++asked
      const settle = (act: () => void) => { waiting.delete(id); clearTimeout(timer); act() }
      const timer = setTimeout(() => settle(() => fail(new Error(`the local DSH did not answer: ${message.op}`))), limitMs)
      waiting.set(id, (answer) => settle(() => (answer.ok ? done(answer.value ?? {}) : fail(new Error(answer.message)))))
      void ended.then(() => { if (waiting.has(id)) settle(() => fail(new Error(`the local DSH ended: ${message.op}`))) })
      child.send({ ...message, id }, (error) => { if (error && waiting.has(id)) settle(() => fail(error)) })
    }),
    stop: () => stopping ??= (async () => {
      if (isGone()) return
      if (child.connected) child.send(STOP, () => {})
      else child.kill('SIGTERM')
      const force = setTimeout(() => {
        // Windows leaves the processes that it has started.
        if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).once('error', () => child.kill())
        else child.kill('SIGKILL')
      }, STOP_TIMEOUT_MS)
      await ended
      clearTimeout(force)
    })(),
  }
}
