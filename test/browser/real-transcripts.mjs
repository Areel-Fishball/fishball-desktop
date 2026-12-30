/**
 * Opens this computer's own agent sessions in the viewer and prints counts and times, never content. Not part of any
 * test run; macOS only, needs `npm run build`:
 *   node_modules/.bin/node test/browser/real-transcripts.mjs [claude-code|codex|dsh|antigravity]
 *
 * DSH runs in a temporary home. Only a temporary copy of our plugin gets the real home folder, and the system's
 * sandbox refuses every write to the agents' folders and every access to their databases.
 */
import assert from 'node:assert/strict'
import { execFile, spawn, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { PROFILE_ARGS } from '../../kernel/profile.mjs'
import { buildProfile } from '../../scripts/build-profile.mjs'
import { track } from '../../scripts/lib/cleanup.mjs'
import { ROOT } from '../../scripts/lib/dsh.mjs'
import { createHome, launchBrowser } from './host.mjs'

const PLUGIN = 'fishball-local-agents'
const AGENTS = process.argv[2] ? [process.argv[2]] : ['claude-code', 'codex', 'dsh', 'antigravity']
const RECENT = 8
const LARGEST = 5
const PAGES = 12
const REAL = realpathSync(homedir())
const FOLDERS = ['.claude', '.codex', '.dsh', '.gemini', 'Library/Application Support/orca'].map((path) => join(REAL, path))
const TRANSCRIPTS = {
  'claude-code': ['.claude/projects'], codex: ['.codex/sessions', '.codex/archived_sessions'], dsh: ['.dsh/sessions'],
  antigravity: ['.gemini/antigravity/brain', '.gemini/antigravity-cli/brain'],
}
const { SCREENSHOTS } = process.env

const home = createHome()
const guarded = join(home.home, 'guarded')
mkdirSync(guarded)

/** The kernel enforces this on DSH and everything it starts. */
function sandbox() {
  const under = [...FOLDERS, realpathSync(guarded)].map((path) => `(subpath ${JSON.stringify(path)})`).join(' ')
  const file = join(home.home, 'read-only.sb')
  writeFileSync(file, `(version 1)(allow default)(deny file-write* ${under})
(deny file-read-data (require-all (require-any ${under}) (regex #"\\.(db|sqlite)(-wal|-shm|-journal)?$")))`)
  return file
}

/** What sandboxes refuse, read live: on a busy Mac the stored log loses entries within seconds. */
function watchRefusals() {
  const stream = spawn('/usr/bin/log', ['stream', '--style', 'compact', '--predicate', 'sender == "Sandbox" AND eventMessage CONTAINS "deny"'], { stdio: ['ignore', 'pipe', 'ignore'] })
  track(stream.pid)
  let text = ''
  stream.stdout.setEncoding('utf8').on('data', (chunk) => { text += chunk })
  return {
    /** Makes the sandbox refuse a write, until the stream reports it. */
    async control(rules, name) {
      const path = join(realpathSync(guarded), name)
      for (const end = Date.now() + 20_000; Date.now() < end; await sleep(500)) {
        assert.notEqual(spawnSync('/usr/bin/sandbox-exec', ['-f', rules, '/usr/bin/touch', path]).status, 0, 'the sandbox refuses writes')
        if (text.includes(path)) return
      }
      stream.kill()
      assert.fail('the system log shows what the sandbox refused')
    },
    by: (pid) => text.split('\n').filter((line) => line.includes(`(${pid})`) && FOLDERS.some((folder) => line.includes(folder))),
    stop: () => stream.kill(),
  }
}

async function startGuardedHost() {
  const profile = await buildProfile(home.dshHome)
  const link = join(profile, 'node_modules', PLUGIN)
  const copy = join(home.home, PLUGIN)
  cpSync(realpathSync(link), copy, { recursive: true, filter: (path) => !path.includes('/test') && !path.includes('/src') })
  const entry = join(copy, 'lib/index.js')
  const parts = readFileSync(entry, 'utf8').split('homedir()')
  assert.equal(parts.length, 2, 'the plugin asks for the home folder in one place')
  writeFileSync(entry, parts.join(JSON.stringify(REAL)))
  rmSync(link)
  cpSync(copy, link, { recursive: true })

  const rules = sandbox()
  const refusals = watchRefusals()
  await refusals.control(rules, 'before')
  const child = spawn('/usr/bin/sandbox-exec', ['-f', rules, join(ROOT, 'node_modules/node/bin/node'), join(ROOT, 'node_modules/@deepseek-ai/dsh/lib/bin.js'),
    ...PROFILE_ARGS, '--no-open', '--host', '127.0.0.1', '--port', '0'], { env: { ...home.env, DSH_HOME: home.dshHome }, stdio: ['ignore', 'pipe', 'pipe'] })
  track(child.pid)
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk })
  for (const end = Date.now() + 60_000; Date.now() < end && child.exitCode === null; await sleep(100)) {
    const url = /http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/.exec(output)?.[0]
    if (url) return { url, child, rules, refusals }
  }
  child.kill('SIGKILL')
  refusals.stop()
  throw new Error('the host did not start')
}

/** Files of the agents' folders that the host has open, by access mode, sampled while it works. */
function watchOpenFiles(pid) {
  const seen = { samples: 0, read: 0, write: 0, databases: 0 }
  let stopped = false
  const done = (async () => {
    while (!stopped) {
      const listing = await promisify(execFile)('/usr/sbin/lsof', ['-nP', '-p', String(pid), '-F', 'an'], { maxBuffer: 1e8 }).then((r) => r.stdout, (e) => e.stdout ?? '')
      seen.samples++
      let mode = ''
      for (const line of listing.split('\n')) {
        if (line[0] === 'a') mode = line.slice(1)
        if (line[0] !== 'n' || !FOLDERS.some((folder) => line.slice(1).startsWith(`${folder}/`))) continue
        if (/\.(db|sqlite)/.test(line)) seen.databases++
        if (mode.trim() === 'r') seen.read++
        else if (mode.trim()) seen.write++
      }
      await sleep(100)
    }
  })()
  return async () => { stopped = true; await done; return seen }
}

/** Size of each transcript, by whatever part of its path holds the session id. */
function sizes(agent) {
  const found = []
  for (const folder of TRANSCRIPTS[agent]) {
    const out = spawnSync('/usr/bin/find', [join(REAL, folder), '-type', 'f', '(', '-name', '*.jsonl', '-o', '-name', '*.jsonl.zst*', ')', '-size', '+100k', '-exec', '/usr/bin/stat', '-f', '%z %N', '{}', '+'], { encoding: 'utf8', maxBuffer: 1e8 })
    for (const line of (out.stdout ?? '').split('\n')) if (line) found.push({ size: Number(line.split(' ', 1)[0]), path: line.slice(line.indexOf(' ') + 1) })
  }
  return found.sort((a, b) => b.size - a.size)
}

const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1] ?? 0
const round = Math.round

async function listAll(get, agent) {
  let previous = -1
  for (const end = Date.now() + 60_000; Date.now() < end; await sleep(1_200)) {
    const all = []
    let cursor
    do {
      const { body } = await get(`sessions?agent=${agent}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
      all.push(...body.sessions)
      cursor = body.cursor
    } while (cursor)
    if (all.length > 0 && all.length === previous) return all
    previous = all.length
  }
  throw new Error('the list never settled')
}

/** Whether a transcript row holds the result of a call, by the row's own fields: any text may mention the same words. */
const isResult = (row, id) => row.type === 'tool/result'
  // A call made by another call has its own id, and its row names both.
  || (row.type === 'tool/ptc-dispatch' && JSON.stringify(row).includes(`"subCallId":${JSON.stringify(id)}`))
  || /(_output|_end|item_completed)$/.test(row.payload?.type)
  || (Array.isArray(row.message?.content) && row.message.content.some((part) => part.tool_use_id === id))

/** Reads a session back page by page, and compares its open tool calls with the file itself. */
async function checkMessages(get, session, file, totals) {
  let before
  const seen = new Set()
  let newer = Infinity
  const running = []
  for (let page = 0; page < PAGES; page++) {
    const { status, body, ms, bytes } = await get(`messages?key=${encodeURIComponent(session.key)}${before ? `&before=${encodeURIComponent(before)}` : ''}`)
    if (status !== 200) { totals.badStatus++; return }
    totals.pages++
    totals.pageMs.push(ms)
    totals.maxPageBytes = Math.max(totals.maxPageBytes, bytes)
    let last = -1
    for (const message of body.messages) {
      totals.messages++
      if (seen.has(message.id)) totals.repeated++
      seen.add(message.id)
      if (message.seq < last || message.seq >= newer) totals.wrongOrder++
      last = message.seq
      if (message.blocks.length === 0) totals.emptyMessages++
      for (const block of message.blocks) {
        if (block.type !== 'tool') continue
        totals.tools++
        if (block.state === 'running') running.push(block.callId)
        else if (block.output === undefined && !block.diffs?.length) totals.withoutOutput++
      }
    }
    newer = body.messages[0]?.seq ?? newer
    before = body.before
    if (!before) break
  }
  totals.unfinished += running.length
  if (running.length === 0 || !file) return
  const raw = /zstd?$/.test(file.path) ? spawnSync('zstd', ['-dc', file.path], { maxBuffer: 2e9 }).stdout : readFileSync(file.path)
  const lines = raw.toString('latin1').split('\n')
  const missing = running.filter((id) => lines.some((line) => line.includes(id) && isResult(JSON.parse(line), id)))
  if (missing.length === 0) return
  // A live session may have written the result after we read the page.
  const { body } = await get(`messages?key=${encodeURIComponent(session.key)}`)
  const finished = new Set(body.messages.flatMap((message) => message.blocks).filter((block) => block.type === 'tool' && block.state !== 'running').map((block) => block.callId))
  totals.missingResults += missing.filter((id) => !finished.has(id)).length
}

async function checkView(page, session, totals, name) {
  const panel = page.locator('[data-fishball-local-agents]')
  const scroll = panel.locator('[data-fla-scroll]')
  await panel.getByRole('textbox').fill(session.nativeId)
  const row = panel.locator(`[data-row="${session.key}"]`)
  await row.first().waitFor({ timeout: 15_000 })
  const start = performance.now()
  await row.first().click()
  // Codex keeps files of sessions that hold nothing but settings.
  const empty = panel.getByText('This session has no messages yet')
  await scroll.locator('article').or(panel.getByRole('alert')).or(empty).first().waitFor({ timeout: 20_000 })
  totals.openMs.push(performance.now() - start)
  if (await empty.count()) { totals.emptySessions++; return }
  totals.alerts += await panel.getByRole('alert').count()
  const frames = await scroll.evaluate(async (element) => {
    const times = []
    let last = performance.now()
    for (let step = 0; step < 40; step++) {
      element.scrollTop -= element.clientHeight * 0.8
      await new Promise(requestAnimationFrame)
      times.push(performance.now() - last)
      last = performance.now()
    }
    return times
  })
  totals.frameMs.push(...frames)
  // Rows get their real height a moment after they are drawn.
  await sleep(300)
  const look = await scroll.evaluate((element) => {
    const articles = [...element.querySelectorAll('article')].map((article) => article.getBoundingClientRect()).sort((a, b) => a.top - b.top)
    return {
      overlaps: articles.filter((box, index) => index > 0 && box.top < articles[index - 1].bottom - 1).length,
      sideways: element.scrollWidth > element.clientWidth + 1 ? 1 : 0,
      flat: articles.filter((box) => box.height < 2).length,
    }
  })
  for (const key of Object.keys(look)) totals[key] += look[key]
  const card = scroll.locator('.fla-card [role=button]').filter({ visible: true }).first()
  if (await card.count()) await card.click({ timeout: 2_000 }).catch(() => { totals.cardsNotOpened++ })
  await sleep(150)
  if (SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOTS, `${name}.png`) })
}

let host
let browser
try {
  host = await startGuardedHost()
  const { url, child } = host
  const stopWatching = watchOpenFiles(child.pid)
  const { origin } = new URL(url)
  browser = await launchBrowser({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--no-proxy-server'] })
  const login = await fetch(url, { redirect: 'manual' })
  const cookie = login.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
  const get = async (path) => {
    const start = performance.now()
    const response = await fetch(`${origin}/api/local-agents/${path}`, { headers: { cookie } })
    const text = await response.text()
    return { status: response.status, body: JSON.parse(text), ms: performance.now() - start, bytes: text.length }
  }
  for (const agent of AGENTS) {
    const totals = {
      badStatus: 0, pages: 0, messages: 0, repeated: 0, wrongOrder: 0, emptyMessages: 0, tools: 0, withoutOutput: 0, unfinished: 0, missingResults: 0, maxPageBytes: 0,
      pageMs: [], openMs: [], frameMs: [], alerts: 0, overlaps: 0, sideways: 0, flat: 0, cardsNotOpened: 0, emptySessions: 0, viewFailed: 0, pageErrors: 0, consoleErrors: 0,
    }
    const start = performance.now()
    const sessions = await listAll(get, agent)
    const listMs = performance.now() - start
    const files = sizes(agent)
    const fileOf = (session) => files.find(({ path }) => path.includes(session.nativeId))
    const largest = files.map(({ path }) => sessions.find((session) => path.includes(session.nativeId))).filter(Boolean)
    const chosen = [...new Set([...sessions.slice(0, RECENT), ...[...new Set(largest)].slice(0, LARGEST)])]
    const page = await browser.newPage({ viewport: { width: 1280, height: 850 } })
    page.setDefaultTimeout(10_000)
    const errors = new Set()
    page.on('pageerror', (error) => { totals.pageErrors++; errors.add(error.name) })
    page.on('console', (message) => { if (message.type() === 'error') totals.consoleErrors++ })
    await page.goto(url, { timeout: 45_000 })
    await page.locator('[data-conversation-scroll]').waitFor()
    await page.getByRole('button', { name: 'Local Agents', exact: true }).click()
    for (const [index, session] of chosen.entries()) {
      await checkMessages(get, session, fileOf(session), totals)
      await checkView(page, session, totals, `${agent}-${index}`).catch((error) => { totals.viewFailed++; errors.add(`${error.name} ${/real-transcripts\.mjs:\d+/.exec(error.stack)?.[0]}`) })
    }
    await page.close()
    const { pageMs, openMs, frameMs, ...counts } = totals
    const spread = (values) => `${round(median(values))}/${round(Math.max(0, ...values))}`
    console.log(agent, JSON.stringify({
      sessions: sessions.length, untitled: sessions.filter((session) => !session.title.trim()).length, opened: chosen.length,
      largestMB: round((files[0]?.size ?? 0) / 1e6), listMs: round(listMs), 'pageMs median/max': spread(pageMs), 'openMs median/max': spread(openMs), 'frameMs median/max': spread(frameMs), ...counts, errors: [...errors],
    }))
  }
  const open = await stopWatching()
  await host.refusals.control(host.rules, 'after')
  const denied = host.refusals.by(child.pid)
  console.log('open files', JSON.stringify(open), 'denied writes or database reads by DSH:', denied.length)
} finally {
  await browser?.close()
  if (host) {
    host.refusals.stop()
    host.child.kill('SIGTERM')
    await Promise.race([new Promise((done) => host.child.once('exit', done)), sleep(10_000)])
    host.child.kill('SIGKILL')
  }
  home.remove()
}
