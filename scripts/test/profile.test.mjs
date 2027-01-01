import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as boot from '@deepseek-ai/dsh-app-boot'
import { prepareProfile } from '../../kernel/profile.mjs'
import { buildProfile } from '../build-profile.mjs'
import { ROOT, safeDshHome } from '../lib/dsh.mjs'

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const manifest = (file) => readJson(join(ROOT, file))

test('refreshing a profile keeps user bundles and patches, and fishball-core last', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'fishball-profile-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = await buildProfile(home)
  const file = join(dir, 'package.json')
  const first = readJson(file)
  assert.deepEqual(first.dsh.profile.bundles, manifest('kernel/profile.json').dsh.profile.bundles)

  first.dsh.profile.bundles.push('user-plugin')
  first.dependencies['user-plugin'] = '1.0.0'
  writeFileSync(file, JSON.stringify(first))
  writeFileSync(join(dir, 'cordis.patch.yml'), '# mine\n[]\n')
  await buildProfile(home)
  const second = readJson(file)
  assert.deepEqual(second.dsh.profile.bundles.slice(-2), ['user-plugin', 'fishball-core'])
  assert.equal(second.dependencies['user-plugin'], '1.0.0')
  assert.match(readFileSync(join(dir, 'cordis.patch.yml'), 'utf8'), /# mine/)

  await buildProfile(home, { without: ['fishball-generic'] })
  assert.ok(!readJson(file).dsh.profile.bundles.includes('fishball-generic'))
  assert.equal(lstatSync(join(dir, 'node_modules/fishball-generic'), { throwIfNoEntry: false }), undefined)
  // Removing the links must never reach the packages they point at.
  assert.ok(manifest('packages/generic/package.json'))
})

test('a shipped bundle that the user disabled or removed stays that way', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'fishball-profile-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const template = manifest('kernel/profile.json')
  // The app was moved or replaced between two starts.
  const start = (version, shipped = template) => prepareProfile({ boot, dshHome: home, template: shipped, locate: (name) => join(home, version, name) })
  const file = join(start('v1'), 'package.json')
  const edit = (change) => { const now = readJson(file); change(now); writeFileSync(file, JSON.stringify(now)) }
  const bundles = () => readJson(file).dsh.profile.bundles
  const link = (name) => readlinkSync(join(home, 'profiles/fishball/node_modules', name))

  // Disabled on the Plugins page: DSH takes it out of the list and keeps the dependency.
  edit((now) => { now.dsh.profile.bundles = now.dsh.profile.bundles.filter((name) => name !== 'fishball-generic') })
  start('v2')
  assert.ok(!bundles().includes('fishball-generic'))
  assert.equal(link('fishball-generic'), join(home, 'v2/fishball-generic'), 'it can still be switched on')
  assert.equal(readJson(file).dependencies['fishball-generic'], `link:${join(home, 'v2/fishball-generic')}`)

  // Switched on again: DSH appends it, after fishball-core.
  edit((now) => { now.dsh.profile.bundles.push('fishball-generic') })
  start('v2')
  assert.deepEqual(bundles().slice(-2), ['fishball-generic', 'fishball-core'])

  // Removed: the dependency is gone too.
  edit((now) => {
    now.dsh.profile.bundles = now.dsh.profile.bundles.filter((name) => name !== 'fishball-generic')
    delete now.dependencies['fishball-generic']
  })
  start('v3')
  assert.ok(!bundles().includes('fishball-generic'))
  assert.ok(!('fishball-generic' in readJson(file).dependencies))

  // The README's way to get it back: forget what this profile has had.
  edit((now) => { delete now.fishballDesktop })
  start('v3')
  assert.ok(bundles().includes('fishball-generic'))
  assert.equal(link('fishball-generic'), join(home, 'v3/fishball-generic'))

  // A bundle that is new in an upgrade is switched on once.
  const next = structuredClone(template)
  next.dsh.profile.bundles.splice(-1, 0, 'fishball-new')
  next.dependencies['fishball-new'] = '2.0.0'
  start('v4', next)
  assert.deepEqual(bundles().slice(-2), ['fishball-new', 'fishball-core'])
})

test('a bundle that the kernel no longer brings leaves the profile, and the user\'s own plugins stay', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'fishball-profile-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const template = manifest('kernel/profile.json')
  const earlier = structuredClone(template)
  earlier.dsh.profile.bundles.splice(-1, 0, 'fishball-old')
  earlier.dependencies['fishball-old'] = '1.0.0'
  const start = (version, shipped) => {
    for (const name of Object.keys(shipped.dependencies)) mkdirSync(join(home, version, name), { recursive: true })
    return prepareProfile({ boot, dshHome: home, template: shipped, locate: (name) => join(home, version, name) })
  }
  const dir = start('v1', earlier)
  const file = join(dir, 'package.json')
  const link = join(dir, 'node_modules/fishball-old')
  const installed = readJson(file)
  assert.ok(installed.dsh.profile.bundles.includes('fishball-old') && lstatSync(link).isSymbolicLink())
  installed.dsh.profile.bundles.push('user-plugin')
  Object.assign(installed.dependencies, { 'user-plugin': '1.0.0', linked: 'link:/elsewhere' })

  const off = structuredClone(installed)
  off.dsh.profile.bundles = off.dsh.profile.bundles.filter((name) => name !== 'fishball-old')
  const uninstalled = structuredClone(off)
  delete uninstalled.dependencies['fishball-old']
  for (const [state, before] of Object.entries({ on: installed, off, uninstalled })) {
    start('v1', earlier)
    writeFileSync(file, JSON.stringify(before))
    // The app deletes the kernel before this one after an update, or only later.
    if (state === 'on') rmSync(join(home, 'v1'), { recursive: true })
    start('v2', template)
    const after = readJson(file)
    assert.deepEqual(after.dsh.profile.bundles, [...template.dsh.profile.bundles.slice(0, -1), 'user-plugin', 'fishball-core'], state)
    assert.deepEqual(Object.keys(after.dependencies).sort(), [...Object.keys(template.dependencies), 'linked', 'user-plugin'].sort(), state)
    assert.equal(lstatSync(link, { throwIfNoEntry: false }), undefined, state)
    assert.deepEqual(after.fishballDesktop.seen, template.dsh.profile.bundles, state)
  }
})

test('the real DSH home is refused', () => {
  for (const path of ['.dsh', '.dsh/profiles', '.DSH']) assert.throws(() => safeDshHome(join(homedir(), path)), /refusing/)
})

test('every pin agrees with versions.json', () => {
  const versions = manifest('versions.json')
  const root = manifest('package.json')
  for (const name of ['@deepseek-ai/dsh', 'fishball-core', 'node']) assert.equal(root.dependencies[name], versions[name])
  assert.equal(manifest('apps/desktop/package.json').devDependencies.electron, versions.electron)
  for (const file of ['', 'packages/contract/', 'packages/local-dsh/', 'packages/generic/', 'apps/desktop/']) {
    assert.equal(manifest(`${file}package.json`).version, versions.product)
  }

  const core = manifest('node_modules/fishball-core/package.json')
  for (const plugin of ['local-dsh', 'generic']) assert.equal(manifest(`packages/${plugin}/package.json`).engines.dsh, core.engines.dsh)
  // Without an override, npm resolves these "*" peers to an old DSH.
  const overrides = root.overrides['fishball-core']
  assert.deepEqual(Object.keys(overrides).sort(), Object.keys(core.peerDependencies).sort())
  for (const [name, version] of Object.entries(overrides)) assert.equal(manifest(`node_modules/${name}/package.json`).version, version)
  for (const [name, version] of Object.entries(overrides)) if (name.includes('/dsh-')) assert.equal(version, versions['@deepseek-ai/dsh'])
})
