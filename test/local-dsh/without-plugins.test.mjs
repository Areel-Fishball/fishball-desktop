/** A start without the user's plugins, in the kernel's real host: what makes Fishball fail is left out, and stays installed. Needs `npm run build`. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { makeHome, startFishball } from './harness.mjs'

const GOOD = 'synthetic-good'
const BAD = 'synthetic-bad'
/** Its row has no id, so no patch can name it. */
const NAMELESS = 'synthetic-nameless'
const CRASH = 'export function apply() { process.exit(7) }\n'
const without = { env: { FISHBALL_WITHOUT_PLUGINS: '1' } }

function addPlugin(home, name, code, patch) {
  const profile = join(home.dsh, 'profiles/fishball')
  const folder = join(profile, 'node_modules', name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', exports: './index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(folder, 'cordis.patch.yml'), JSON.stringify(patch))
  writeFileSync(join(folder, 'index.js'), code)
  const file = join(profile, 'package.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.dependencies[name] = '1.0.0'
  manifest.dsh.profile.bundles.push(name)
  writeFileSync(file, JSON.stringify(manifest))
}
const bundles = (home) => JSON.parse(readFileSync(join(home.dsh, 'profiles/fishball/package.json'), 'utf8')).dsh.profile.bundles
/** What the app asks a host after an update. */
const works = ({ child }) => new Promise((done) => {
  child.on('message', (message) => { if (message.works) done(message.works) })
  child.send('fishball-works')
})

test('a start without the user\'s plugins', async (t) => {
  const home = makeHome()
  t.after(() => home.remove())
  const marker = join(home.temp, 'good-ran')
  const start = async (options) => { const fishball = await startFishball(home, options); t.after(() => fishball.stop()); return fishball }
  let fishball = await start()
  assert.deepEqual(await works(fishball), [])
  await fishball.stop()

  addPlugin(home, GOOD, `import { writeFileSync } from 'node:fs'\nexport function apply() { writeFileSync(${JSON.stringify(marker)}, '') }\n`, [{ insert: [{ id: GOOD, name: GOOD }] }])
  fishball = await start()
  assert.ok(existsSync(marker))
  assert.deepEqual(await works(fishball), [])
  await fishball.stop()

  // It ends the host, and it switches off a row of ours, which must come back.
  addPlugin(home, BAD, CRASH, [{ insert: [{ id: BAD, name: BAD }] }, { id: 'webserver', disabled: true }])
  await assert.rejects(startFishball(home))
  const manifest = bundles(home)
  fishball = await start(without)
  assert.deepEqual(await works(fishball), [])
  assert.equal((await fishball.ask('/api/local-agents/sessions')).status, 200)
  assert.deepEqual(bundles(home), manifest, 'both are still installed and on')
  await fishball.stop()
  await assert.rejects(startFishball(home), 'only that one start left it out')

  addPlugin(home, NAMELESS, CRASH, [{ insert: [{ name: NAMELESS }] }])
  fishball = await start(without)
  assert.deepEqual(await works(fishball), [])
  assert.ok(!bundles(home).includes(NAMELESS) && bundles(home).includes(BAD), 'the one that no patch can name is switched off')
  assert.ok(existsSync(join(home.dsh, 'profiles/fishball/node_modules', NAMELESS)))
})

test('a host whose conversations cannot be opened says so, though its page loads', async (t) => {
  const home = makeHome()
  t.after(() => home.remove())
  const first = await startFishball(home)
  await first.stop()
  const file = join(home.dsh, 'storages/workspace.json')
  // As an older DSH meets the list that a newer one has written.
  writeFileSync(file, readFileSync(file, 'utf8').replace(/("version":\s*)\d+/, '$1999'))
  const fishball = await startFishball(home)
  t.after(() => fishball.stop())
  assert.equal((await fishball.ask('/')).status, 200)
  assert.match((await works(fishball)).join(), /DSH cannot open conversations/)
})
