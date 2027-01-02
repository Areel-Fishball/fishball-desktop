/**
 * Installs, starts, connects, stops and removes the local DSH. Everything runs one after another, each step can be repeated, and
 * what is on the disk says where to go on after a crash.
 */
import { randomInt } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { rm, statfs } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Choice, Models, Problem, Status, Step } from '../contract.ts'
import type { Child, ChildOptions } from './child.ts'
import { AGENTS_PLUGIN, type Copy } from './copy.ts'

/** One DSH in fishball-core's list, as far as it is read here. */
export interface Target {
  targetId: string
  endpointEpoch: string
  url: string
  state: string
  link?: { state?: string }
}
/** `fishballInstance.ui.targets` of fishball-core. */
export interface Targets {
  list(): { targets: readonly Target[] } | undefined
  onChange(listener: () => void): () => void
  add(url: string, options: { managed: true }): Promise<{ ok: boolean, code?: string, targetId?: string }>
  setUrl(targetId: string, url: string, options: { confirmed: true, managed: true }): Promise<{ ok: boolean, code?: string }>
  remove(targetId: string, options: { confirmed: true }): Promise<{ ok: boolean, code?: string }>
  /**
   * Lets core connect once. It never does so by itself, because while the local DSH is off any program can take its port, and would get
   * the token. So this is only called while our own process runs and listens there.
   */
  open(targetId: string, endpointEpoch: string): Promise<{ ok: boolean, code?: string }>
  close(targetId: string): void
  /** Its external agents, as its connector tells them. `offered` beside a `version`: the plugin there is older than the one tested with this DSH. */
  agents(targetId: string): Promise<{ ok: boolean, state?: string, version?: string, offered?: string }>
  installAgents(targetId: string): Promise<{ ok: boolean, code?: string }>
}
/** Fishball's credentials: references, which are for writing, and the records of its plugins. */
export interface Secrets {
  get(ref: string): Promise<string | undefined>
  set(ref: string, value: string): Promise<void>
  hasRecord(key: string): Promise<boolean>
}
export interface Options {
  /** Fishball's own DSH home. All of the local DSH is inside, so that the app backs it up and restores it together with Fishball. */
  dshHome: string
  entry: string
  targets: Targets
  secrets: Secrets
  /** What is set up in Fishball's DSH, for the one copy that the local DSH gets. */
  copy(): Promise<Copy>
  spawn(options: ChildOptions): Child
  log(message: string): void
  limits?: Partial<typeof LIMITS>
}

/** On the disk beside its home. `on`: it starts with Fishball. */
interface Saved {
  version: 1
  on: boolean
  port?: number
  /** Its row in Fishball's list. Another epoch: the user has given that row another address, and it is not ours any more. */
  targetId?: string
  endpointEpoch?: string
  /** Its address has changed, probably because another program has the old one. The token is made anew. */
  renew?: boolean
}

const LIMITS = {
  /** Its home starts with a few megabytes; the rest is for the first conversations. */
  freeBytes: 200 * 1024 * 1024,
  /** On a busy computer, or when a virus scanner looks at everything first. */
  upMs: 120_000,
  connectMs: 30_000,
  /** An attempt that failed gets this long before the next one. What is seen at once is from before the token. */
  againMs: 2_000,
  /** While it runs, each attempt waits twice as long as the one before, up to this. */
  againMaxMs: 60_000,
  /** One that Fishball left behind in a crash is gone within two seconds. */
  portMs: 8_000,
  pollMs: 250,
  /** Settings start and stop what they belong to. */
  copyMs: 120_000,
  /** One plugin with everything that it needs, over a slow network. */
  pluginMs: 15 * 60_000,
  agentsPollMs: 1_000,
}
const HOST = '127.0.0.1'
const ENDPOINT = '/api/agent/mcp'
/** Below the ports that Linux (32768), macOS and Windows (49152) give to any program that asks for one. */
const PORTS = { from: 20_000, to: 30_000, tries: 50 }
const CONNECTED = 'connected'
const CONNECTING = 'connecting'
/** The connector's word for a plugin for external agents that is just being installed (its AGENTS_STATE). */
const INSTALLING = 'installing'

/** core's names for a target's token, `credentialNames` in its src/link/credentials.js: where it is handed over, and where core keeps it once it was accepted. */
const tokenRef = ({ targetId, endpointEpoch }: Target) => `FISHBALL_TARGET_TOKEN_${targetId}__${endpointEpoch}`.replaceAll('-', '_')
const tokenRecord = ({ targetId, endpointEpoch }: Target) => `fishball-core/token-${targetId}-${endpointEpoch}`

class Failure extends Error {
  readonly problem: Problem
  constructor(problem: Problem, message: string) { super(message); this.problem = problem }
}
class Cancelled extends Error {}

const isFree = (port: number) => new Promise<boolean>((done) => {
  const server = createServer()
  server.once('error', () => done(false))
  server.listen(port, HOST, () => server.close(() => done(true)))
})
async function freePort(): Promise<number> {
  for (let tries = 0; tries < PORTS.tries; tries++) {
    const port = randomInt(PORTS.from, PORTS.to)
    if (await isFree(port)) return port
  }
  throw new Failure('port', 'no free port was found')
}
const isFull = (error: unknown) => ['ENOSPC', 'EDQUOT'].includes((error as NodeJS.ErrnoException)?.code ?? '')

export class LocalDsh {
  readonly #options: Options
  readonly #limits: typeof LIMITS
  readonly #home: string
  readonly #file: string
  #status: Status
  #child: Child | undefined
  #queue: Promise<unknown> = Promise.resolve()
  #starting: Promise<void> | undefined
  #cancel = new AbortController()
  #again: { ms: number, timer?: NodeJS.Timeout | undefined }
  readonly #unsubscribe: () => void
  #closed = false
  /** The plugins that come from Fishball: whether that goes on, and which could not be installed in this run. */
  #plugins: { copying?: true, missing?: string[] } = {}

  constructor(options: Options) {
    this.#options = options
    this.#limits = { ...LIMITS, ...options.limits }
    this.#home = join(options.dshHome, 'local-dsh')
    this.#file = join(options.dshHome, 'local-dsh.json')
    this.#status = { state: this.#saved() ? 'stopped' : 'absent' }
    this.#again = { ms: this.#limits.againMs }
    this.#unsubscribe = options.targets.onChange(() => this.#keep())
  }

  status(): Status {
    const targetId = this.#mine()?.targetId
    const model = this.#child?.model()
    // Taken out of the list in Fishball's settings: it runs, but gets no work.
    const status: Status = this.#isLost() ? { state: 'failed', problem: 'connect' } : this.#status
    return { ...status, ...targetId !== undefined && { targetId }, ...model !== undefined && { model }, ...this.#child && this.#plugins, ...status.state === 'failed' && this.#child?.runs() && { isUp: true } }
  }

  /** With Fishball's own start: goes on with what was on, also an installation that was cut short. */
  resume(): void { if (this.#saved()?.on) void this.start() }

  /** Pressing it twice, or in two windows, is one start. */
  start(): Promise<void> {
    if (this.#starting) return this.#starting
    if (this.#closed || (this.#child && this.#status.state === 'running' && !this.#isLost())) return Promise.resolve()
    this.#cancel = new AbortController()
    const { signal } = this.#cancel
    return this.#starting = this.#run(async () => {
      try {
        await this.#end()
        await this.#begin(signal)
      } catch (error) {
        const problem = error instanceof Failure ? error.problem : isFull(error) ? 'disk' : 'start'
        // With its token switched off it stays, because that is undone on its own page.
        if (problem !== 'token' || signal.aborted) await this.#end()
        if (signal.aborted) { this.#status = { state: 'stopped' }; return }
        this.#options.log(`the local DSH did not start: ${problem}: ${(error as Error).message}`)
        this.#status = { state: 'failed', problem }
      }
    }).finally(() => { this.#starting = undefined })
  }

  /** @param stayOn whether it starts again with Fishball */
  stop(stayOn = false): Promise<void> {
    this.#cancel.abort()
    return this.#run(async () => {
      const saved = this.#saved()
      if (!saved) return
      if (this.#child) this.#status = { state: 'stopping' }
      await this.#end()
      this.#status = { state: 'stopped' }
      if (stayOn) return
      // It has ended already: a full disk must not keep it running.
      try { this.#save({ ...saved, on: false }) } catch (error) {
        this.#options.log(`that the local DSH is off was not saved: ${(error as Error).message}`)
        this.#status = { state: 'stopped', problem: 'save' }
      }
    })
  }

  async restart(): Promise<void> {
    await this.stop(true)
    await this.start()
  }

  /** To another port, when something else has taken its own. Fishball then sees a new DSH: the sessions stay, but tasks under way lose theirs. */
  async move(): Promise<void> {
    await this.stop(true)
    await this.#run(async () => {
      const saved = this.#saved()
      if (saved) { const { port: _old, ...rest } = saved; this.#save({ ...rest, renew: true }) }
    }).catch((error) => { this.#options.log(`the local DSH was not moved: ${error.message}`) })
    await this.start()
  }

  /** Takes all of it away: its conversations, its plugins and its settings too. */
  async remove(): Promise<void> {
    await this.stop()
    await this.#run(async () => {
      const saved = this.#saved()
      if (!saved) return
      try {
        // First what takes room, in case the disk is full and nothing can be written. Windows keeps files for a moment after their program has ended.
        await rm(this.#home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
        const mine = this.#mine()
        if (mine) {
          const answer = await this.#options.targets.remove(mine.targetId, { confirmed: true })
          if (!answer.ok && this.#mine()) throw new Error(`it is still in Fishball's list (${answer.code})`)
        }
        rmSync(this.#file, { force: true })
        this.#status = { state: 'absent' }
      } catch (error) {
        this.#options.log(`the local DSH was not removed: ${(error as Error).message}`)
        this.#status = { state: 'failed', problem: 'remove' }
      }
    })
  }

  /** The address that logs in to its page, for the user's browser. */
  page(): string | undefined { return this.#status.state === 'running' || this.#status.state === 'failed' ? this.#child?.page() : undefined }

  /** Fishball ends. What was on stays on. */
  async close(): Promise<void> {
    this.#closed = true
    this.#unsubscribe()
    this.#cancel.abort()
    await this.#run(() => this.#end())
  }

  #run<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#queue.then(work)
    this.#queue = done.catch(() => {})
    return done
  }

  #saved(): Saved | undefined {
    try { return JSON.parse(readFileSync(this.#file, 'utf8')) } catch { return undefined }
  }
  #save(next: Saved): Saved {
    // In one step, so a crash or a full disk leaves the old one.
    try {
      writeFileSync(`${this.#file}.tmp`, JSON.stringify(next) + '\n', { mode: 0o600, flush: true })
      renameSync(`${this.#file}.tmp`, this.#file)
    } catch (error) { rmSync(`${this.#file}.tmp`, { force: true }); throw error }
    return next
  }

  #step(step: Step, signal: AbortSignal): void {
    if (signal.aborted) throw new Cancelled()
    this.#status = { state: 'working', step }
  }

  async #begin(signal: AbortSignal): Promise<void> {
    this.#step('prepare', signal)
    const { bavail, bsize } = await statfs(this.#options.dshHome)
    if (bavail * bsize < this.#limits.freeBytes) throw new Failure('disk', `${Math.round(bavail * bsize / 1e6)} MB are free`)
    // Written before anything else: an installation that is cut short goes on at the next start.
    let saved = this.#save({ version: 1, ...this.#saved(), on: true })
    if (saved.port === undefined) saved = this.#save({ ...saved, port: await freePort() })
    const port = saved.port!
    for (const end = Date.now() + this.#limits.portMs; !await isFree(port); await sleep(this.#limits.pollMs)) {
      if (signal.aborted) throw new Cancelled()
      if (Date.now() >= end) throw new Failure('port', `port ${port} is taken`)
    }
    mkdirSync(this.#home, { recursive: true, mode: 0o700 })

    this.#step('start', signal)
    const child = this.#options.spawn({ entry: this.#options.entry, home: this.#home, port, log: join(this.#home, 'host.log') })
    this.#child = child
    void child.gone.then(() => this.#shut(child))
    void child.ended.then((how) => {
      if (this.#child !== child || this.#status.state === 'working') return
      this.#child = undefined
      if (this.#status.state !== 'running') return
      this.#options.log(`the local DSH ended by itself: ${how}`)
      this.#status = { state: 'failed', problem: /ENOSPC/.test(child.tail()) ? 'disk' : 'ended' }
    })
    await this.#within(child.up, this.#limits.upMs, signal, () => new Failure('start', 'it was not ready in time')).catch((error) => {
      if (error instanceof Failure || error instanceof Cancelled) throw error
      const words = child.tail()
      throw new Failure(/ENOSPC/.test(words) ? 'disk' : /EADDRINUSE/.test(words + error.message) ? 'port' : 'start', error.message)
    })
    // Once. Later it has its own settings, whatever Fishball's are. A copy that was cut short goes on, and one from before 1.6.0 had only the models.
    const before = await child.ask({ op: 'state' }) as { isWhole: boolean, left: string[], ended?: string }
    const copy = before.isWhole && before.left.length === 0 ? undefined : await this.#options.copy()
    if (copy && !before.isWhole) await child.ask({ op: 'copy', ...copy, plugins: copy.plugins.map(({ name }) => name) }, this.#limits.copyMs)
    const plugins = copy?.plugins.filter(({ name }) => !before.isWhole || before.left.includes(name)) ?? []

    this.#step('pair', signal)
    const target = await this.#enlist(`http://${HOST}:${port}${ENDPOINT}`)
    await this.#pair(child, target)

    this.#step('connect', signal)
    const began = Date.now()
    for (let tried = began; ; await sleep(this.#limits.pollMs)) {
      if (signal.aborted) throw new Cancelled()
      const now = this.#mine()
      if (!now) throw new Failure('connect', 'its row in the list was removed or changed')
      if (now.state === CONNECTED && child.runs()) break
      if (Date.now() - began > this.#limits.connectMs) throw new Failure('connect', `the connection is ${now.link?.state ?? now.state}`)
      if (now.state !== CONNECTING && Date.now() - tried > this.#limits.againMs) {
        // Core gives up on a refusal, and waits longer after each failure. What it holds may be a wrong token, as after its data was
        // restored, or one that it cannot use. The right one costs nothing to give again.
        await this.#pair(child, now, true)
        tried = Date.now()
      }
    }
    this.#again.ms = this.#limits.againMs
    // Asked for before anybody sees it connected, so that whoever looks finds the installation under way. No plugin keeps it from being used.
    if (plugins.some(({ name }) => name === AGENTS_PLUGIN)) await this.#options.targets.installAgents(target.targetId).catch(() => {})
    const missing = before.ended === undefined ? [] : [before.ended]
    this.#plugins = plugins.length > 0 ? { copying: true } : missing.length > 0 ? { missing } : {}
    this.#status = { state: 'running' }
    this.#keep()
    void this.#agentsFollow(target.targetId).catch((error) => { this.#options.log(`its external agents were not looked at: ${error.message}`) })
    if (copy && plugins.length > 0) void this.#copyPlugins(child, target.targetId, { ...copy, plugins }, missing)
  }

  /** One after another, as each changes what DSH runs. One that fails for want of a network is tried again at the next start. `missing`: the one that ended it the last time. */
  async #copyPlugins(child: Child, targetId: string, { plugins, rows }: Copy, missing: string[]): Promise<void> {
    for (const plugin of plugins) {
      try {
        if (plugin.name === AGENTS_PLUGIN) await this.#agentsInstalled(child, targetId)
        const { isThere } = await child.ask({ op: 'plugin', plugin, rows }, this.#limits.pluginMs)
        // Its own line beside the DSH says how the one for external agents stands.
        if (!isThere && plugin.name !== AGENTS_PLUGIN) missing.push(plugin.name)
      } catch (error) {
        if (!child.runs()) return
        this.#options.log(`the plugin ${plugin.name} was not copied to the local DSH: ${(error as Error).message}`)
        missing.push(plugin.name)
      }
    }
    if (child === this.#child) this.#plugins = missing.length > 0 ? { missing } : {}
  }

  /** Until the connector has installed the plugin for external agents, or could not. While DSH takes it in, an answer may fail. */
  async #agentsInstalled(child: Child, targetId: string): Promise<void> {
    for (const end = Date.now() + this.#limits.pluginMs; child.runs() && Date.now() < end; await sleep(this.#limits.agentsPollMs)) {
      const answer = await this.#options.targets.agents(targetId).catch(() => undefined)
      if (answer?.ok && answer.state !== INSTALLING) return
    }
  }

  /** What can be its default model, and which one is. Undefined while it does not run. */
  async models(): Promise<Models | undefined> {
    return this.#status.state === 'running' ? await this.#child?.ask({ op: 'models' }) as Models | undefined : undefined
  }
  async choose(choice: Choice): Promise<void> {
    if (this.#status.state !== 'running' || !this.#child) throw new Error('it does not run')
    await this.#child.ask({ op: 'choose', ...choice })
  }

  /**
   * A new kernel brings another DSH, which was tested with another version of the plugin for external agents. The user never chose this DSH's version,
   * so the plugin follows it here, at the start, before any work runs. One that is not installed stays so, and a newer one is left alone.
   */
  async #agentsFollow(targetId: string): Promise<void> {
    const { version, offered } = await this.#options.targets.agents(targetId)
    if (version !== undefined && offered !== undefined) await this.#options.targets.installAgents(targetId)
  }

  async #within<T>(work: Promise<T>, ms: number, signal: AbortSignal, late: () => Error): Promise<T> {
    const timer = new AbortController()
    try {
      return await Promise.race([
        work,
        sleep(ms, undefined, { signal: timer.signal }).then(() => { throw late() }),
        new Promise<never>((_done, fail) => { signal.addEventListener('abort', () => fail(new Cancelled()), { once: true, signal: timer.signal }) }),
      ])
    } finally { timer.abort() }
  }

  #isLost(): boolean { return this.#status.state === 'running' && !this.#mine() }

  /** Its row in Fishball's list. */
  #mine(): Target | undefined {
    const saved = this.#saved()
    return this.#options.targets.list()?.targets.find((target) => target.targetId === saved?.targetId && target.endpointEpoch === saved.endpointEpoch)
  }

  /** Lets Fishball connect, if our process is there to answer. */
  async #open(child: Child, target: Target): Promise<void> {
    if (child !== this.#child || !child.runs()) throw new Failure('connect', 'it is gone')
    const answer = await this.#options.targets.open(target.targetId, target.endpointEpoch)
    if (!answer.ok) throw new Failure('connect', `its row in the list is not its own (${answer.code})`)
  }
  /** At once, when our process ends or is about to. */
  #shut(child: Child): void {
    if (child !== this.#child) return
    clearTimeout(this.#again.timer)
    this.#again.timer = undefined
    const targetId = this.#saved()?.targetId
    if (targetId !== undefined) this.#options.targets.close(targetId)
  }
  /** While it runs: a connection that is lost, as when Fishball's settings change, is made again. */
  #keep(): void {
    if (this.#status.state !== 'running' || this.#again.timer !== undefined) return
    const state = this.#mine()?.state
    if (state === CONNECTED) this.#again.ms = this.#limits.againMs
    if (state === undefined || state === CONNECTED || state === CONNECTING) return
    this.#again.timer = setTimeout(() => {
      this.#again.timer = undefined
      const [child, target] = [this.#child, this.#mine()]
      if (this.#status.state !== 'running' || !child || !target || target.state === CONNECTED) return
      this.#again.ms = Math.min(this.#again.ms * 2, this.#limits.againMaxMs)
      // A failure that looks like the last one changes nothing in the list, so this asks for the next attempt itself.
      this.#pair(child, target).catch((error) => {
        this.#options.log(`the local DSH was not connected again: ${error.message}`)
        if (error instanceof Failure && error.problem === 'token' && this.#status.state === 'running') this.#status = { state: 'failed', problem: 'token' }
      }).finally(() => this.#keep())
    }, this.#again.ms)
  }

  /**
   * Its place in Fishball's list. The user may have taken it out there, and a crash may have kept its id or epoch from being saved.
   * What this returns is always a managed row, so the token may be written for it.
   */
  async #enlist(url: string): Promise<Target> {
    const { targets } = this.#options
    const mine = this.#mine()
    if (mine?.url === url) return mine
    // Another row with its address is from before that crash, or the user has made it, for example by changing ours and changing it back.
    // Core would dial that one at any time, also while our process is off, so it gives way to a managed one.
    const find = () => targets.list()?.targets.find((one) => one.url === url)
    const other = find()
    if (other) await targets.remove(other.targetId, { confirmed: true })
    const answer = mine ? await targets.setUrl(mine.targetId, url, { confirmed: true, managed: true }) : await targets.add(url, { managed: true })
    const target = find()
    if (!answer.ok || !target) throw new Failure('connect', `it did not get into the list (${answer.code})`)
    this.#save({ ...this.#saved()!, targetId: target.targetId, endpointEpoch: target.endpointEpoch })
    return target
  }

  /** Makes sure that Fishball has the token of the local DSH, and lets it connect. `again`: what it has was refused. */
  async #pair(child: Child, target: Target, again = false): Promise<void> {
    const { secrets } = this.#options
    const { renew = false, ...saved } = this.#saved()!
    const { value, isNew, isOff } = await child.ask({ op: 'pair', renew })
    if (isOff) throw new Failure('token', 'its token is switched off')
    const has = await secrets.hasRecord(tokenRecord(target)) || await secrets.get(tokenRef(target)) !== undefined
    if (isNew || again || !has) await secrets.set(tokenRef(target), String(value))
    if (renew) this.#save(saved)
    await this.#open(child, target)
  }

  async #end(): Promise<void> {
    const child = this.#child
    if (child) this.#shut(child)
    this.#child = undefined
    await child?.stop()
  }

  /** For tests and for looking at it by hand. */
  get home(): string { return this.#home }
  get isInstalled(): boolean { return existsSync(this.#file) }
}
