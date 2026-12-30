/** The kernel's host from this checkout in a temporary home, with a stand-in model, for tests of the local DSH. Needs `npm run build`. */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { track } from '../../scripts/lib/cleanup.mjs'
import { ROOT } from '../../scripts/lib/dsh.mjs'

export * from './model.mjs'

export const ROUTE = '/api/fishball-local-dsh'
const NODE = join(ROOT, 'node_modules/node/bin', process.platform === 'win32' ? 'node.exe' : 'node')

export async function until(condition, what, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const value = await condition(); if (value) return value }
  throw new Error(`waited in vain: ${typeof what === 'function' ? what() : what}`)
}
export const isAlive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

/** With it, `fishball.say` works. */
const TALK = { insert: [{ id: 'fishball-test-talk', name: join(ROOT, 'test/local-dsh/talk.mjs') }] }

export function makeHome({ rows, key = 'sk-stand-in', records, dshHome } = {}) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-local-dsh-')))
  const home = { temp, user: join(temp, 'user'), dsh: dshHome ?? join(temp, 'dsh'), project: join(temp, 'project') }
  for (const dir of [home.user, join(home.dsh, 'profiles/fishball'), home.project]) mkdirSync(dir, { recursive: true })
  if (rows) {
    writeFileSync(join(home.dsh, 'profiles/fishball/cordis.patch.yml'), JSON.stringify([...rows, TALK]))
    writeFileSync(join(home.dsh, '.credentials.yaml'), `version: 1\nrefs:\n  MINE_KEY: ${key}\n${records ? `records: ${JSON.stringify(records)}\n` : ''}`, { mode: 0o600 })
  }
  home.remove = () => rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  return home
}

/** A DSH's page, as a browser that opened its address. `rpc` is what the page's own buttons use. */
export async function logIn(url) {
  const { origin } = new URL(url)
  const login = await fetch(url, { redirect: 'manual' })
  const cookie = login.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
  const ask = async (path, body, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(origin + path, { method, headers: { cookie, origin, ...body !== undefined && { 'content-type': 'application/json' } }, ...body !== undefined && { body: JSON.stringify(body) } })
    return { status: response.status, body: await response.json().catch(() => undefined) }
  }
  async function rpc(method, args = {}) {
    const { body } = await ask(`/api/${method}`, { type: 'client-request', rpcId: crypto.randomUUID(), method, payload: { args } })
    if (!body?.result?.ok) throw new Error(`${method}: ${JSON.stringify(body)}`)
    return body.result.value
  }
  return { origin, ask, rpc }
}

export async function startFishball(home, { entry = join(ROOT, 'kernel/host.mjs'), env = {}, port = 0, ms = 90_000 } = {}) {
  const child = spawn(NODE, [entry, '--no-open', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: home.dsh, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { PATH: process.env.PATH, HOME: home.user, USERPROFILE: home.user, TMPDIR: process.env.TMPDIR ?? tmpdir(), DSH_HOME: home.dsh, DSH_AGENTS_HOME: join(home.temp, 'agents'), FISHBALL_INTERFACE: '1', FISHBALL_PNPM: join(ROOT, 'apps/desktop/lib/pnpm/bin/pnpm.mjs'), ...env },
  })
  track(child.pid)
  const fishball = { child, output: '' }
  let url
  for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on('line', (line) => { url ??= /http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/.exec(line)?.[0]; fishball.output += line + '\n' })
  const ended = new Promise((done) => child.once('exit', done))
  await until(() => { if (child.exitCode !== null) throw new Error(fishball.output); return url }, () => fishball.output, ms)
  const { origin, ask, rpc } = await logIn(url)
  Object.assign(fishball, {
    url, origin, ended, ask, rpc,
    status: async () => (await ask(ROUTE)).body,
    /** The local DSH's own page. */
    local: async () => logIn((await ask(`${ROUTE}/open`, {})).body.url),
    press: (action, body = {}) => ask(`${ROUTE}/${action}`, body),
    say: (text) => ask('/api/fishball-test/say', { text }),
    board: async () => (await ask('/api/fishball-taskboard/board')).body,
    targets: async () => (await ask('/api/fishball/targets')).body.targets,
    async becomes(state, ms = 60_000) {
      let last
      return until(async () => { last = await fishball.status(); return last?.state === state && last }, () => `${state}, but it is ${JSON.stringify(last)}\n${fishball.output.slice(-3000)}`, ms)
    },
    stop: async () => { child.kill('SIGTERM'); await ended },
    kill: async () => { child.kill('SIGKILL'); await ended },
  })
  return fishball
}

/** The process of the local DSH, found by its script and, in its environment, its home. Linux and macOS. */
export function localPids(home) {
  return execFileSync('ps', ['axeww', '-o', 'pid=,args='], { encoding: 'utf8' }).split('\n').filter((line) => line.includes('local-dsh.mjs') && line.includes(home.dsh)).map((line) => Number(line.trim().split(/\s+/)[0]))
}
export const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined)
