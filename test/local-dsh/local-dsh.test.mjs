/**
 * The local DSH with the real host, the real DSH and the real connector, and a stand-in model. `npm run test:local-dsh`, after `npm run build`.
 * No test has a network: the environment has no proxy, and nothing here asks for one.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttp } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { isAlive, localPids, makeHome, modelRows, readJson, standInModel, startFishball, until, workingModel } from './harness.mjs'

const KEY = 'sk-stand-in'
const saved = (home) => readJson(join(home.dsh, 'local-dsh.json'))
const childFile = (home, name) => join(home.dsh, 'local-dsh', name)
const noneLeft = (home) => until(() => localPids(home).length === 0, 'no process is left', 15_000)

async function world(t, { model, ...options } = {}) {
  const used = model ?? await standInModel(() => ({ text: 'ok' }))
  const home = makeHome({ rows: modelRows(used.url), key: KEY, ...options })
  const w = { home, model: used, running: [] }
  w.start = async (more) => { const fishball = await startFishball(home, more); w.running.push(fishball); return fishball }
  t.after(async () => {
    for (const fishball of w.running) if (fishball.child.exitCode === null && fishball.child.signalCode === null) await fishball.stop()
    await noneLeft(home)
    used.close()
    home.remove()
  })
  return w
}
const install = async (fishball) => { await fishball.press('install'); return fishball.becomes('running') }

test('one press installs it, and it does a task from the board', async (t) => {
  const project = mkdtempSync(join(tmpdir(), 'fishball-project-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const model = await workingModel({ folder: project })
  const { home, start } = await world(t, { model })
  const fishball = await start()
  assert.deepEqual(await fishball.status(), { state: 'absent' })
  assert.equal(localPids(home).length, 0, 'nothing runs before it is asked for')
  const status = await install(fishball)
  assert.equal(status.model, 'ok')
  await fishball.say('Please make a file.')
  await until(() => existsSync(join(project, 'hello.txt')), () => `the file\n${JSON.stringify(model.results).slice(-3000)}`)
  assert.equal(readFileSync(join(project, 'hello.txt'), 'utf8'), 'made by the local DSH')
  const task = await until(async () => (await fishball.board()).tasks.find((one) => one.title === 'Make a file' && one.status === 'awaiting_review'), () => `the task is submitted\n${JSON.stringify(model.results).slice(-3000)}`)
  assert.ok(task)
  assert.ok(model.seen.every(({ key }) => key === `Bearer ${KEY}`), 'both use the key of Fishball')
  const log = readFileSync(childFile(home, 'host.log'), 'utf8')
  assert.doesNotMatch(log + fishball.output.replace(fishball.url, ''), new RegExp(`${KEY}|token=(?!\\[hidden\\])`), 'no secret is in a log')
})

test('two presses at once, and one more later, are one installation, with a page of its own', async (t) => {
  const { home, start } = await world(t)
  const fishball = await start()
  await Promise.all([fishball.press('install'), fishball.press('install'), fishball.press('start')])
  await fishball.becomes('running')
  const pids = localPids(home)
  assert.equal(pids.length, 1)
  const { body } = await fishball.press('open')
  const page = await fetch(body.url, { redirect: 'manual' })
  assert.ok(page.status < 400 && page.headers.getSetCookie().length > 0, 'its own page lets the user in')
  await fishball.press('install')
  assert.equal((await fishball.status()).state, 'running')
  assert.deepEqual(localPids(home), pids)
  assert.equal((await fishball.targets()).filter(({ kind }) => kind === 'remote').length, 1)
})

test('cancelled, turned off, turned on again and restarted', async (t) => {
  const { home, start } = await world(t)
  const fishball = await start()
  await fishball.press('install')
  await until(async () => (await fishball.status()).step === 'start', 'it starts')
  await fishball.press('stop')
  await fishball.becomes('stopped', 15_000)
  await noneLeft(home)
  await install(fishball)
  const [pid] = localPids(home)
  await fishball.press('restart')
  await until(() => !isAlive(pid), 'the old one has ended')
  const { targetId } = await fishball.becomes('running')
  await fishball.press('stop')
  await fishball.becomes('stopped')
  await fishball.stop()
  const next = await start()
  assert.deepEqual(await next.status(), { state: 'stopped', targetId }, 'off stays off')
  await noneLeft(home)
})

for (const step of ['prepare', 'start', 'pair', 'connect']) {
  test(`Fishball is killed in the installation, at "${step}": the next start goes on with it`, async (t) => {
    const { home, start } = await world(t)
    const fishball = await start()
    await fishball.press('install')
    const order = ['prepare', 'start', 'pair', 'connect']
    await until(async () => { const { step: now, state } = await fishball.status(); return state === 'running' || order.indexOf(now) >= order.indexOf(step) }, step)
    await fishball.kill()
    await noneLeft(home)
    const next = await start()
    await next.becomes('running')
    assert.equal((await next.targets()).filter(({ kind }) => kind === 'remote').length, 1)
    assert.equal(localPids(home).length, 1)
  })
}

test('Fishball is killed while the local DSH works: it ends too, and both go on after the next start', async (t) => {
  const project = mkdtempSync(join(tmpdir(), 'fishball-project-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  let release
  const gate = new Promise((done) => { release = done })
  let holds = true
  const model = await workingModel({ folder: project, hold: async (role) => { if (role === 'work' && holds) await gate } })
  const { home, start } = await world(t, { model })
  const fishball = await start()
  const before = await install(fishball)
  await fishball.say('Please make a file.')
  await until(() => model.said.work > 0, () => `it works\n${JSON.stringify(model.results).slice(-2000)}`)
  await fishball.kill()
  await noneLeft(home)
  holds = false
  release()
  const next = await start()
  assert.equal((await next.becomes('running')).targetId, before.targetId)
  await until(async () => (await next.board()).tasks.some(({ status }) => status === 'awaiting_review'), () => `the task goes on\n${JSON.stringify(model.said)}\n${JSON.stringify(model.results).slice(-3000)}`, 90_000)
})

test('it ends by itself: the page says so, and one press starts it again', async (t) => {
  const { home, start } = await world(t)
  const fishball = await start()
  await install(fishball)
  process.kill(localPids(home)[0], 'SIGKILL')
  assert.equal((await fishball.becomes('failed')).problem, 'ended')
  await fishball.press('start')
  await fishball.becomes('running')
})

/** A program of somebody else on the local DSH's port. Keeps what it is sent. */
async function stranger(t, port) {
  const seen = []
  const server = createHttp((request, response) => { seen.push(`${request.method} ${request.url}`); response.writeHead(404).end() })
  await until(() => new Promise((done) => { server.once('error', () => done(false)); server.listen(port, '127.0.0.1', () => done(true)) }), 'the port', 10_000)
  let gone
  const leave = () => gone ??= new Promise((done) => { server.closeAllConnections(); server.close(done) })
  t.after(leave)
  return { seen, leave, port: server.address().port }
}
/** Longer than Fishball's first tries to connect again. */
const WATCH_MS = 8_000

test('whoever has its port while it is off, after a crash or at a new start of Fishball gets nothing, and after a move the old token is worth nothing', async (t) => {
  const { home, start } = await world(t)
  let fishball = await start()
  const { targetId } = await install(fishball)
  const token = () => /token: (dsht_\S+)/.exec(readFileSync(join(home.dsh, '.credentials.yaml'), 'utf8'))[1]
  const first = token()
  const { port } = saved(home)

  await fishball.press('stop')
  await fishball.becomes('stopped')
  let other = await stranger(t, port)
  await fishball.ask('/api/fishball/targets/retry', { targetId })
  await sleep(WATCH_MS)
  assert.deepEqual(other.seen, [], 'while it is off')
  await other.leave()

  await fishball.press('start')
  await fishball.becomes('running')
  assert.equal(token(), first, 'it is kept, because the sessions belong to it')
  process.kill(localPids(home)[0], 'SIGKILL')
  other = await stranger(t, port)
  await fishball.becomes('failed')
  await sleep(WATCH_MS)
  assert.deepEqual(other.seen, [], 'after a crash')

  // It was on, so the new Fishball wants to start it, and finds its port taken.
  await fishball.kill()
  fishball = await start()
  assert.equal((await fishball.becomes('failed')).problem, 'port')
  await sleep(WATCH_MS)
  assert.deepEqual(other.seen, [], 'at a new start of Fishball')

  await fishball.press('move')
  assert.equal((await fishball.becomes('running')).targetId, targetId)
  assert.notEqual(saved(home).port, port)
  assert.equal(saved(home).renew, undefined)
  await sleep(WATCH_MS)
  assert.deepEqual(other.seen, [], 'after the move')
  assert.notEqual(token(), first)
  const ask = (secret) => fetch(`http://127.0.0.1:${saved(home).port}/api/agent/oauth/token`, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', client_id: /agentId: (\S+)/.exec(readFileSync(join(home.dsh, '.credentials.yaml'), 'utf8'))[1], client_secret: secret, resource: `http://127.0.0.1:${saved(home).port}/api/agent/mcp` }),
  }).then(({ status }) => status)
  assert.deepEqual([await ask(first), await ask(token())], [401, 200])
})

test('a connection that is lost while it runs is made again', async (t) => {
  const { start } = await world(t)
  const fishball = await start()
  const { targetId } = await install(fishball)
  const state = async () => (await fishball.targets()).find((one) => one.targetId === targetId).state
  await fishball.ask('/api/fishball/targets/retry', { targetId })
  await until(async () => await state() !== 'connected', 'it is lost', 10_000)
  await until(async () => await state() === 'connected', 'it is back', 20_000)
})

test('its port is taken: it says so, and moves on request', async (t) => {
  const { home, start } = await world(t)
  const fishball = await start()
  const { targetId } = await install(fishball)
  await fishball.press('stop')
  await fishball.becomes('stopped')
  const { port } = saved(home)
  await stranger(t, port)
  await fishball.press('start')
  assert.equal((await fishball.becomes('failed')).problem, 'port')
  await fishball.press('move')
  assert.equal((await fishball.becomes('running')).targetId, targetId)
  assert.notEqual(saved(home).port, port)
})

test('its row gets another address of the user while it runs: that row is left alone, also when it is removed', async (t) => {
  const { home, start } = await world(t)
  const fishball = await start()
  const { targetId } = await install(fishball)
  const other = await stranger(t, 0)
  const url = `http://127.0.0.1:${other.port}/api/agent/mcp`
  assert.equal((await fishball.ask('/api/fishball/targets/url', { targetId, url, confirmed: true })).status, 200)
  assert.equal((await fishball.becomes('failed')).problem, 'connect')
  await fishball.press('start')
  assert.notEqual((await fishball.becomes('running')).targetId, targetId, 'it has a new row')
  await fishball.press('remove', { confirmed: true })
  await fishball.becomes('absent')
  assert.deepEqual((await fishball.targets()).map((one) => [one.targetId, one.url]), [[targetId, url]])
  assert.deepEqual(other.seen, [], 'it never got a token')
})

test('its row is changed and changed back, or made anew by hand: it starts again, and its token goes to nobody else', async (t) => {
  const { home, start } = await world(t)
  const fishball = await start()
  await install(fishball)
  const { port } = saved(home)
  const url = `http://127.0.0.1:${port}/api/agent/mcp`
  const ask = async (action, body) => assert.equal((await fishball.ask(`/api/fishball/targets/${action}`, body)).status, 200)
  const row = async () => (await fishball.targets()).find((one) => one.url === url).targetId
  const byHand = {
    'changed and changed back': async (targetId) => { for (const to of ['http://127.0.0.1:9/api/agent/mcp', url]) await ask('url', { targetId, url: to, confirmed: true }) },
    'removed and added': async (targetId) => { await ask('remove', { targetId, confirmed: true }); await ask('add', { url }) },
  }
  for (const [what, change] of Object.entries(byHand)) {
    await change(await row())
    assert.equal((await fishball.becomes('failed')).problem, 'connect', what)
    await fishball.press('start')
    assert.equal((await fishball.becomes('running')).targetId, await row(), what)
    assert.equal((await fishball.targets()).length, 1, what)
    await fishball.press('stop')
    await fishball.becomes('stopped')
    const other = await stranger(t, port)
    await sleep(WATCH_MS)
    assert.deepEqual(other.seen, [], what)
    await other.leave()
    await fishball.press('start')
    await fishball.becomes('running')
  }
})

test('Fishball has a wrong token, or none, or lost its place in the list: it is paired again', async (t) => {
  const { home, start } = await world(t)
  const file = join(home.dsh, '.credentials.yaml')
  let fishball = await start()
  await install(fishball)
  for (const change of [(text) => text.replace(/token: dsht_\S+/, `token: dsht_${'0'.repeat(43)}`), (text) => text.replaceAll('fishball-core/token-', 'fishball-core/lost-')]) {
    await fishball.stop()
    const old = readFileSync(file, 'utf8')
    assert.notEqual(change(old), old)
    writeFileSync(file, change(old), { mode: 0o600 })
    fishball = await start()
    await fishball.becomes('running')
  }
  const { targetId } = await fishball.status()
  const removed = await fishball.ask('/api/fishball/targets/remove', { targetId, confirmed: true })
  assert.equal(removed.status, 200, JSON.stringify(removed))
  assert.equal((await fishball.becomes('failed')).problem, 'connect')
  await fishball.press('start')
  assert.notEqual((await fishball.becomes('running')).targetId, targetId)
})

test('a new one copies the models of Fishball once; from then on each has its own', async (t) => {
  const { home, model, start } = await world(t)
  let fishball = await start()
  await install(fishball)
  const chosen = async () => { const local = await fishball.local(); return (await local.rpc('models/catalog')).default }
  assert.deepEqual(await chosen(), { provider: 'mine', model: 'stand-in' })

  // On its own page, as its buttons do it.
  const local = await fishball.local()
  const another = { displayName: 'Another', api: 'openai-completions', baseURL: model.url, apiKeyEnv: 'ANOTHER_KEY', models: [{ id: 'its-own', contextWindow: 128000, maxTokens: 4096 }] }
  await local.rpc('credentials/set', { ref: 'ANOTHER_KEY', value: 'sk-its-own' })
  await local.rpc('settings/mutate', { ns: 'llm-pi-ai', ops: [{ op: 'set', path: ['providers', 'another'], value: another }, { op: 'set', path: ['providers', 'mine', 'displayName'], value: 'Changed' }] })
  await local.rpc('settings/mutate', { ns: 'agent-default-model', ops: [{ op: 'set', path: ['provider'], value: 'another' }, { op: 'set', path: ['model'], value: 'its-own' }] })
  assert.deepEqual(await chosen(), { provider: 'another', model: 'its-own' })
  assert.doesNotMatch(readFileSync(join(home.dsh, 'profiles/fishball/cordis.patch.yml'), 'utf8') + readFileSync(join(home.dsh, '.credentials.yaml'), 'utf8'), /its-own|Changed/, 'Fishball keeps its own')

  // And in Fishball: another model, and the key is gone.
  const patch = join(home.dsh, 'profiles/fishball/cordis.patch.yml')
  writeFileSync(patch, readFileSync(patch, 'utf8').replaceAll('stand-in', 'second-model'))
  await fishball.rpc('credentials/unset', { ref: 'MINE_KEY' })
  await sleep(2_000)
  const own = async (what) => {
    assert.deepEqual(await chosen(), { provider: 'another', model: 'its-own' }, what)
    const { providers } = (await (await fishball.local()).rpc('settings/describe')).namespaces.find(({ ns }) => ns === 'llm-pi-ai').value
    assert.deepEqual([providers.mine.displayName, providers.mine.models[0].id], ['Changed', 'stand-in'], what)
    assert.match(readFileSync(childFile(home, '.credentials.yaml'), 'utf8'), new RegExp(KEY), what)
  }
  await own('after a change in Fishball')
  await fishball.press('stop')
  await fishball.becomes('stopped')
  await fishball.press('start')
  await fishball.becomes('running')
  await own('off and on')
  await fishball.press('restart')
  await fishball.becomes('working')
  await fishball.becomes('running')
  await own('restarted')
  await fishball.stop()
  fishball = await start()
  await fishball.becomes('running')
  await own('a new start of Fishball')

  await fishball.press('remove', { confirmed: true })
  await fishball.becomes('absent')
  await install(fishball)
  assert.deepEqual(await chosen(), { provider: 'mine', model: 'second-model' }, 'a new one copies again')
  assert.doesNotMatch(readFileSync(childFile(home, '.credentials.yaml'), 'utf8'), /sk-its-own/)
  assert.equal((await fishball.status()).model, 'none', 'Fishball has no key for it any more, so there was none to copy')
})

const setUp = async (fishball, model) => {
  const local = await fishball.local()
  await local.rpc('credentials/set', { ref: 'ITS_KEY', value: 'sk-its-own' })
  await local.rpc('settings/mutate', { ns: 'llm-pi-ai', ops: [{ op: 'set', path: ['providers', 'its'], value: { api: 'openai-completions', baseURL: model.url, apiKeyEnv: 'ITS_KEY', models: [{ id: 'its-own', contextWindow: 128000, maxTokens: 4096 }] } }] })
  await local.rpc('settings/mutate', { ns: 'agent-default-model', ops: [{ op: 'set', path: ['provider'], value: 'its' }, { op: 'set', path: ['model'], value: 'its-own' }] })
}

/** A plugin in a folder of its own, not yet installed. It notes the settings that it runs with, in the home of the DSH that it is in. `more`: what else it does. */
function folderPlugin(home, name, more = '') {
  const folder = join(home.temp, name)
  mkdirSync(folder)
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name, version: '1.2.3', type: 'module', exports: { '.': './index.js', './package.json': './package.json' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(folder, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: name, name, config: { color: 'red', size: 1 } }] }]))
  writeFileSync(join(folder, 'index.js'), `import { writeFileSync } from 'node:fs'\nimport { join } from 'node:path'\nexport function apply(ctx, config) { writeFileSync(join(process.env.DSH_HOME, '${name}-ran.json'), JSON.stringify(config))${more} }\n`)
  return folder
}
const installPlugin = async (fishball, folder) => assert.equal((await fishball.rpc('pluginManager/installBundle', { spec: folder })).application, 'applied')
const copied = (fishball) => until(async () => { const status = await fishball.status(); return status.state === 'running' && !status.copying && status }, 'the plugins are there', 60_000)
const settingsOf = async (dsh) => Object.fromEntries((await dsh.rpc('settings/describe')).namespaces.map(({ ns, value }) => [ns, value]))
const change = (dsh, ns, values) => dsh.rpc('settings/mutate', { ns, ops: Object.entries(values).map(([key, value]) => ({ op: 'set', path: key.split('/'), value })) })
const choice = async (fishball) => (await fishball.ask('/api/fishball-local-dsh/models')).body.chosen
const MCP = { transport: 'streamable-http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer ${credential:DOCS_TOKEN}' } }
const childKeys = (home) => readFileSync(childFile(home, '.credentials.yaml'), 'utf8')

test('a new one gets the models, a plugin with its settings, the MCP servers and their secrets, the skills and the instructions', async (t) => {
  const model = await standInModel(() => ({ text: 'ok' }))
  const { home, start } = await world(t, { model, rows: [...modelRows(model.url), { id: 'trial-plugin', config: { color: 'blue', size: 1, secret: 'PLUGIN_KEY' } }] })
  mkdirSync(join(home.dsh, 'skills/hello'), { recursive: true })
  writeFileSync(join(home.dsh, 'skills/hello/SKILL.md'), '---\nname: hello\ndescription: Says hello\n---\nHello')
  writeFileSync(join(home.dsh, 'AGENTS.md'), 'Be brief.')
  const fishball = await start()
  await installPlugin(fishball, folderPlugin(home, 'trial-plugin'))
  for (const [ref, value] of Object.entries({ PLUGIN_KEY: 'sk-plugin', DOCS_TOKEN: 'sk-docs', UNUSED_KEY: 'sk-unused' })) await fishball.rpc('credentials/set', { ref, value })
  await change(fishball, 'mcp-manager', { 'servers/docs': MCP })
  await change(fishball, 'ui-theme', { preference: 'dark' })

  assert.equal((await install(fishball)).model, 'ok')
  const status = await copied(fishball)
  assert.equal(status.missing, undefined)
  const settings = await settingsOf(await fishball.local())
  assert.equal(settings['llm-pi-ai'].providers.mine.baseURL, model.url)
  assert.deepEqual(settings['mcp-manager'].servers.docs.headers, MCP.headers)
  assert.equal(settings['ui-theme'].preference, 'dark')
  assert.deepEqual(readJson(childFile(home, 'trial-plugin-ran.json')), { color: 'blue', size: 1, secret: 'PLUGIN_KEY' })
  const secrets = childKeys(home)
  for (const value of [KEY, 'sk-plugin', 'sk-docs']) assert.ok(secrets.includes(value), 'each secret that is named')
  assert.ok(!secrets.includes('sk-unused'))
  assert.equal(readFileSync(childFile(home, 'AGENTS.md'), 'utf8'), 'Be brief.')
  assert.ok(existsSync(childFile(home, 'skills/hello/SKILL.md')))
  assert.deepEqual(await choice(fishball), { provider: 'mine', model: 'stand-in' })
  const manifest = readJson(childFile(home, 'profiles/local/package.json'))
  assert.ok(!Object.keys(manifest.dependencies).some((name) => /^(dsh-)?fishball-/.test(name)), 'nothing of Fishball itself')
  assert.doesNotMatch(readFileSync(childFile(home, 'host.log'), 'utf8') + fishball.output, /sk-plugin|sk-docs|sk-stand-in/, 'no secret is in a log')
})

test('a plugin that is switched off in Fishball is there and off', async (t) => {
  const model = await standInModel(() => ({ text: 'ok' }))
  const { home, start } = await world(t, { model, rows: [...modelRows(model.url), { id: 'trial-plugin', config: { color: 'blue', size: 1 } }] })
  const fishball = await start()
  await installPlugin(fishball, folderPlugin(home, 'trial-plugin'))
  await fishball.rpc('pluginManager/setBundleEnabled', { name: 'trial-plugin', enabled: false })
  await install(fishball)
  assert.equal((await copied(fishball)).missing, undefined)
  const local = await fishball.local()
  const [there] = await local.rpc('pluginManager/listBundles', { options: { names: ['trial-plugin'] } })
  assert.deepEqual([there?.installed, there?.enabled], [true, false])
  assert.equal(existsSync(childFile(home, 'trial-plugin-ran.json')), false)
})

for (const [what, age] of [['has only the models', (file) => writeFileSync(file, '{"version":1,"logins":[]}')], ['has no marker', (file) => rmSync(file)]]) {
  test(`one from before the full copy, which ${what}, gets what is missing at its next start, and keeps what was set there`, async (t) => {
    const { home, model, start } = await world(t)
    let fishball = await start()
    await install(fishball)
    await setUp(fishball, model)
    const local = await fishball.local()
    await local.rpc('credentials/set', { ref: 'MINE_KEY', value: 'sk-changed-there' })
    await change(local, 'llm-pi-ai', { 'providers/mine/displayName': 'Changed there' })
    await change(local, 'ui-theme', { preference: 'dark' })
    await installPlugin(fishball, folderPlugin(home, 'trial-plugin'))
    await fishball.rpc('credentials/set', { ref: 'DOCS_TOKEN', value: 'sk-docs' })
    await change(fishball, 'mcp-manager', { 'servers/docs': MCP })
    await change(fishball, 'ui-theme', { preference: 'light' })
    await fishball.stop()
    age(childFile(home, 'fishball-models.json'))

    fishball = await start()
    await fishball.becomes('running')
    await copied(fishball)
    const check = async (when) => {
      const settings = await settingsOf(await fishball.local())
      assert.deepEqual([settings['ui-theme'].preference, settings['llm-pi-ai'].providers.mine.displayName], ['dark', 'Changed there'], when)
      assert.ok(settings['llm-pi-ai'].providers.its && settings['mcp-manager'].servers.docs, when)
      assert.ok(childKeys(home).includes('sk-changed-there') && childKeys(home).includes('sk-docs') && !childKeys(home).includes(KEY), when)
      assert.ok(existsSync(childFile(home, 'trial-plugin-ran.json')), when)
      assert.deepEqual(await choice(fishball), { provider: 'its', model: 'its-own' }, when)
    }
    await check('at the next start')
    // From now on each has its own.
    await change(fishball, 'mcp-manager', { 'servers/later': MCP })
    await fishball.press('restart')
    await fishball.becomes('working')
    await fishball.becomes('running')
    await check('at the one after it')
    assert.equal((await settingsOf(await fishball.local()))['mcp-manager'].servers.later, undefined)
  })
}

test('a plugin from a folder that is not there any more is named as missing, while the local DSH can be used', async (t) => {
  const { home, start } = await world(t)
  const fishball = await start()
  for (const name of ['lost-plugin', 'trial-plugin']) await installPlugin(fishball, folderPlugin(home, name))
  rmSync(join(home.temp, 'lost-plugin'), { recursive: true })
  assert.equal((await install(fishball)).model, 'ok')
  const { state, missing } = await copied(fishball)
  assert.deepEqual([state, missing], ['running', ['lost-plugin']])
  assert.ok(existsSync(childFile(home, 'trial-plugin-ran.json')), 'the next one is there')
  assert.deepEqual(readJson(childFile(home, 'fishball-models.json')).left, [], 'it is not tried again')
})

const reset = (dsh, ns, path) => dsh.rpc('settings/mutate', { ns, ops: [{ op: 'unset', path: path.split('/') }] })

test('a plugin that ends the local DSH is off at the next start and named, the others come, and it can be switched on by hand', async (t) => {
  const { home, start } = await world(t)
  const fishball = await start()
  // Fishball's copy has the port, so the one in the local DSH fails without anybody who handles it.
  const { port, leave } = await stranger(t, 0)
  await leave()
  await installPlugin(fishball, folderPlugin(home, 'port-plugin', `; const server = process.getBuiltinModule('node:net').createServer(); server.listen(${port}, '127.0.0.1'); ctx.effect(() => () => server.close())`))
  await installPlugin(fishball, folderPlugin(home, 'trial-plugin'))
  await fishball.press('install')
  assert.equal((await fishball.becomes('failed')).problem, 'ended')
  await noneLeft(home)

  await fishball.press('start')
  await fishball.becomes('running')
  assert.deepEqual((await copied(fishball)).missing, ['port-plugin'])
  assert.ok(existsSync(childFile(home, 'trial-plugin-ran.json')), 'the other one is there')
  assert.deepEqual(readJson(childFile(home, 'fishball-models.json')), { version: 2, logins: [], left: [] })
  const there = async () => {
    const [bundle] = await (await fishball.local()).rpc('pluginManager/listBundles', { options: { names: ['port-plugin'] } })
    const { dependencies, dsh } = readJson(childFile(home, 'profiles/local/package.json'))
    return { isInstalled: bundle?.installed && 'port-plugin' in dependencies, isOn: bundle?.enabled, isInProfile: dsh.profile.bundles.includes('port-plugin') }
  }
  assert.deepEqual(await there(), { isInstalled: true, isOn: false, isInProfile: false })

  // Now the port is free for the local DSH.
  await fishball.rpc('pluginManager/setBundleEnabled', { name: 'port-plugin', enabled: false })
  await (await fishball.local()).rpc('pluginManager/setBundleEnabled', { name: 'port-plugin', enabled: true })
  await fishball.press('restart')
  await fishball.becomes('working')
  await fishball.becomes('running')
  assert.equal((await copied(fishball)).missing, undefined)
  assert.deepEqual(await there(), { isInstalled: true, isOn: true, isInProfile: true })
})

test('a plugin that comes later brings only its own settings: what was removed or reset in the local DSH stays so, and nothing new of Fishball comes', async (t) => {
  const model = await standInModel(() => ({ text: 'ok' }))
  const { home, start } = await world(t, { model, rows: [...modelRows(model.url), { id: 'trial-plugin', config: { color: 'blue', size: 1 } }] })
  let fishball = await start()
  await change(fishball, 'mcp-manager', { 'servers/docs': MCP })
  await change(fishball, 'ui-theme', { preference: 'dark' })
  await install(fishball)
  await copied(fishball)
  const shown = async () => { const settings = await settingsOf(await fishball.local()); return { servers: Object.keys(settings['mcp-manager'].servers ?? {}), theme: settings['ui-theme'].preference } }
  assert.deepEqual(await shown(), { servers: ['docs'], theme: 'dark' })
  const local = await fishball.local()
  await reset(local, 'mcp-manager', 'servers/docs')
  await reset(local, 'ui-theme', 'preference')
  const before = await shown()
  assert.deepEqual(before.servers, [])
  assert.notEqual(before.theme, 'dark')
  await change(fishball, 'mcp-manager', { 'servers/later': MCP })
  await installPlugin(fishball, folderPlugin(home, 'trial-plugin'))
  await fishball.stop()
  // As if it could not be fetched until now.
  writeFileSync(childFile(home, 'fishball-models.json'), JSON.stringify({ version: 2, logins: [], left: ['trial-plugin'] }))

  fishball = await start()
  await fishball.becomes('running')
  assert.equal((await copied(fishball)).missing, undefined)
  assert.deepEqual(readJson(childFile(home, 'trial-plugin-ran.json')), { color: 'blue', size: 1 })
  assert.deepEqual(await shown(), before)
})

test('turned off while a plugin is fetched: it is not blamed, and comes at the next start', async (t) => {
  const { home, start } = await world(t)
  const folder = folderPlugin(home, 'slow-plugin')
  execFileSync('tar', ['-czf', join(home.temp, 'slow.tgz'), '-C', home.temp, 'slow-plugin'])
  let isSlow = false
  let asked = 0
  const server = createHttp((_request, response) => { if (isSlow) asked++; else response.end(readFileSync(join(home.temp, 'slow.tgz'))) })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => { server.closeAllConnections(); server.close() })
  rmSync(folder, { recursive: true })
  const fishball = await start()
  await installPlugin(fishball, `http://127.0.0.1:${server.address().port}/slow.tgz`)
  isSlow = true
  await install(fishball)
  await until(() => asked > 0, 'it is asked for')
  const marker = () => readJson(childFile(home, 'fishball-models.json'))
  assert.equal(marker().trying, 'slow-plugin')
  await fishball.press('stop')
  await fishball.becomes('stopped')
  await noneLeft(home)
  assert.deepEqual(marker(), { version: 2, logins: [], left: ['slow-plugin'] })
  isSlow = false
  await fishball.press('start')
  await fishball.becomes('running')
  assert.equal((await copied(fishball)).missing, undefined)
  assert.ok(existsSync(childFile(home, 'slow-plugin-ran.json')))
})

test('the default model is chosen from Fishball', async (t) => {
  const { model, start } = await world(t)
  const fishball = await start()
  await install(fishball)
  await setUp(fishball, model)
  const route = '/api/fishball-local-dsh/models'
  const { status, body } = await fishball.ask(route)
  assert.deepEqual([status, body.ok, body.chosen], [200, true, { provider: 'its', model: 'its-own' }])
  const mine = body.options.find((one) => one.provider === 'mine')
  assert.deepEqual([mine.model, mine.group], ['stand-in', 'Mine'])
  const made = await fishball.ask(route, { provider: 'mine', model: 'stand-in' })
  assert.deepEqual([made.status, made.body.ok], [200, true])
  assert.deepEqual((await (await fishball.local()).rpc('models/catalog')).default, { provider: 'mine', model: 'stand-in' })
  assert.equal((await fishball.ask(route, { provider: 'mine', model: 'nope' })).status, 409)
  assert.deepEqual(await choice(fishball), { provider: 'mine', model: 'stand-in' }, 'the one before stays')
})

test('its token is switched off on its own page: it says so, its page can still be opened, and it goes on once that is undone', async (t) => {
  const { home, start } = await world(t)
  const fishball = await start()
  await install(fishball)
  const old = /token: (dsht_\S+)/.exec(readFileSync(join(home.dsh, '.credentials.yaml'), 'utf8'))[1]
  const turn = async (enabled) => (await fishball.local()).rpc('settings/mutate', { ns: 'dsh-connector', ops: [{ op: 'set', path: ['tokens', '0', 'enabled'], value: enabled }] })
  await turn(false)
  const failed = await fishball.becomes('failed', 90_000)
  assert.deepEqual([failed.problem, failed.isUp], ['token', true])
  await fishball.press('start')
  await fishball.becomes('working')
  assert.equal((await fishball.becomes('failed')).problem, 'token', 'also at the next start')
  await turn(true)
  await fishball.press('start')
  await fishball.becomes('running')
  assert.equal(/token: (dsht_\S+)/.exec(readFileSync(join(home.dsh, '.credentials.yaml'), 'utf8'))[1], old, 'with its old token, so with its sessions')
})

test('its state cannot be saved: it is turned off and removed all the same, and Fishball goes on', async (t) => {
  const { home, start } = await world(t)
  const fishball = await start()
  await install(fishball)
  const block = join(home.dsh, 'local-dsh.json.tmp')
  mkdirSync(join(block, 'in-the-way'), { recursive: true })
  await fishball.press('stop')
  assert.equal((await fishball.becomes('stopped')).problem, 'save')
  await noneLeft(home)
  await fishball.press('move')
  await sleep(1_000)
  await fishball.press('restart')
  await sleep(1_000)
  await fishball.press('remove', { confirmed: true })
  await fishball.becomes('absent')
  assert.equal(existsSync(join(home.dsh, 'local-dsh')), false)
  assert.equal(fishball.child.exitCode, null)
  rmSync(block, { recursive: true })
  await install(fishball)
})

test('it leaves the port of the sign-in page to the DSH of the user', async (t) => {
  const { home, start } = await world(t)
  const fishball = await start()
  await install(fishball)
  assert.match(readFileSync(childFile(home, 'profiles/local/cordis.patch.yml'), 'utf8'), /approval:\s+port: 0/)
  const its = await stranger(t, 47615)
  await fishball.press('restart')
  await fishball.becomes('working')
  await fishball.becomes('running')
  assert.doesNotMatch(readFileSync(childFile(home, 'host.log'), 'utf8'), /approval-port-in-use/)
  await its.leave()
})

test('without a model in Fishball it is installed, says that it has none, and gets one on its own page', async (t) => {
  const { model, start } = await world(t, { rows: [] })
  const fishball = await start()
  assert.equal((await install(fishball)).model, 'none')
  await setUp(fishball, model)
  await until(async () => (await fishball.status()).model === 'ok', 'it has one', 10_000)
})

const ACCOUNT = [{ id: 'llm-pi-ai', config: { providers: { 'openai-codex': {} } } }, { id: 'agent-default-model', config: { provider: 'openai-codex', model: 'gpt-5' } }]
test('the model of Fishball needs an account: it is installed and says so, no sign-in is copied, and another model can be chosen there', async (t) => {
  const { home, model, start } = await world(t, { rows: ACCOUNT, records: { 'llm-pi-ai/openai-codex': { kind: 'grant', payload: { type: 'oauth', access: 'its-account', refresh: 'its-account', expires: 0 } } } })
  const fishball = await start()
  assert.equal((await install(fishball)).model, 'login')
  assert.doesNotMatch(readFileSync(childFile(home, '.credentials.yaml'), 'utf8'), /its-account/)
  await setUp(fishball, model)
  await until(async () => (await fishball.status()).model === 'ok', 'it has one', 10_000)
})

test('a provider that DSH no longer accepts keeps no other one out', async (t) => {
  const model = await standInModel(() => ({ text: 'ok' }))
  const rows = modelRows(model.url)
  rows[0].config.providers.old = { models: [{ id: 'gone' }] }
  const { start } = await world(t, { model, rows })
  const fishball = await start()
  assert.equal((await install(fishball)).model, 'ok')
})

test('removed: nothing of it is left, and it can be installed again', async (t) => {
  const { home, start } = await world(t)
  const fishball = await start()
  await install(fishball)
  assert.equal((await fishball.press('remove')).status, 400, 'only when confirmed')
  await fishball.press('remove', { confirmed: true })
  await fishball.becomes('absent')
  assert.deepEqual(readdirSync(home.dsh).filter((name) => name.startsWith('local-dsh')), [])
  assert.equal((await fishball.targets()).filter(({ kind }) => kind === 'remote').length, 0)
  await noneLeft(home)
  await install(fishball)
})

test('a full disk: it says so and Fishball goes on; with room again, one press is enough', { skip: process.platform !== 'linux' || process.getuid() !== 0 ? 'needs root on Linux' : false }, async (t) => {
  const disk = mkdtempSync(join(tmpdir(), 'fishball-disk-'))
  execFileSync('mount', ['-t', 'tmpfs', '-o', 'size=300m', 'tmpfs', disk])
  t.after(() => { execFileSync('umount', ['-l', disk]); rmSync(disk, { recursive: true, force: true }) })
  const { home, start } = await world(t, { dshHome: join(disk, 'dsh') })
  const fishball = await start()
  const ballast = join(disk, 'ballast')
  const fill = (megabytes) => execFileSync('dd', ['if=/dev/zero', `of=${ballast}`, 'bs=1M', `count=${megabytes}`], { stdio: 'ignore' })
  fill(150)
  await fishball.press('install')
  assert.equal((await fishball.becomes('failed')).problem, 'disk')
  assert.equal(localPids(home).length, 0)
  // Full only after it runs.
  rmSync(ballast)
  await install(fishball)
  try { fill(400) } catch { /* full, as wanted */ }
  await fishball.press('restart')
  assert.equal((await fishball.becomes('failed')).problem, 'disk')
  assert.ok((await fishball.targets()).length > 0)
  rmSync(ballast)
  await fishball.press('start')
  await fishball.becomes('running')
})
