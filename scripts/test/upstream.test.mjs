/** Version selection and the update, on metadata recorded from npm on 2026-12-29, fishball-core 1.5.0 from its package before its release (fields we do not read left out). */
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { ROOT } from '../lib/dsh.mjs'
import { CORE, DSH } from '../../apps/desktop/src/versions.mjs'
import { approveScripts, MANIFESTS, render, selectVersions, versionProblem } from '../lib/upstream.mjs'
import { syncUpstream } from '../sync-upstream.mjs'

const recorded = JSON.parse(readFileSync(new URL('./fixtures/npm-metadata.json', import.meta.url), 'utf8'))
const nodes = { 'the pinned Node': '24.24.0', 'the Node in Electron': '24.22.3' }
const FILES = [...MANIFESTS, 'package-lock.json']

/** @param {(npm: typeof recorded) => void} [change] */
function npm(change = () => {}) {
  const documents = structuredClone(recorded)
  change(documents)
  return async (name) => { assert.ok(documents[name], `${name} was asked for`); return documents[name] }
}
const publish = (documents, name, version, manifest) => { documents[name].versions[version] = { version, ...manifest } }

/** A new fishball-core that needs DSH 0.5 prereleases. */
const release = (documents) => {
  publish(documents, DSH, '0.5.0-alpha.1', { ...documents[DSH].versions['0.4.0-rc.2'], version: '0.5.0-alpha.1' })
  publish(documents, CORE, '1.6.0', { ...documents[CORE].versions['1.5.0'], version: '1.6.0', engines: { dsh: '>=0.5.0-alpha.1 <0.5.1-0' } })
  documents[CORE]['dist-tags'].latest = '1.6.0'
}

test('picks the newest DSH in range, prereleases included, whatever the dist-tags say', async () => {
  const { core, dsh, overrides } = await selectVersions({ metadata: npm((n) => { n[DSH]['dist-tags'].latest = '0.3.0-rc.5' }), nodes })
  assert.deepEqual([core, dsh], ['1.5.0', '0.4.0-rc.2'])
  assert.equal(overrides['@deepseek-ai/dsh-agent'], '0.4.0-rc.2')
  assert.equal(overrides['@deepseek-ai/schemastery'], '3.21.0')

  const pick = async (change) => (await selectVersions({ metadata: npm(change), nodes })).dsh
  const node = { engines: { node: '>=24' }, dependencies: { '@deepseek-ai/schemastery': '~3.21.0' } }
  assert.equal(await pick((n) => publish(n, DSH, '0.4.0-rc.10', node)), '0.4.0-rc.10', 'rc.10 is newer than rc.2')
  assert.equal(await pick((n) => { publish(n, DSH, '0.4.0-rc.10', node); publish(n, DSH, '0.4.0', node) }), '0.4.0', 'a release beats its prereleases')
  assert.equal(await pick((n) => publish(n, DSH, '0.4.1-alpha.1', node)), '0.4.0-rc.2', 'the next prerelease is out of range')
  assert.equal(await pick((n) => { n[CORE]['dist-tags'].latest = '1.4.0' }), '0.3.0-rc.5', 'an older Fishball')
})

test('refuses a DSH that one of our Nodes cannot run', async () => {
  const select = (versions) => selectVersions({ metadata: npm(), nodes: { ...nodes, ...versions } })
  await assert.rejects(select({ 'the pinned Node': '24.22.2' }), /needs Node .*, but the pinned Node is 24\.22\.2/)
  await assert.rejects(select({ 'the Node in Electron': '25.1.0' }), /but the Node in Electron is 25\.1\.0/)
  // It must not settle for an older DSH that would fit.
  const newer = npm((n) => publish(n, DSH, '0.4.0-rc.2', { engines: { node: '>=26' } }))
  await assert.rejects(selectVersions({ metadata: newer, nodes }), /0\.4\.0-rc\.2 needs Node >=26/)
})

test('refuses incomplete metadata', async () => {
  const failing = (change) => selectVersions({ metadata: npm(change), nodes })
  await assert.rejects(failing((n) => { delete n[CORE].versions['1.5.0'].engines }), /no usable engines\.dsh/)
  await assert.rejects(failing((n) => { n[CORE].versions['1.5.0'].engines.dsh = '>=9' }), /no published/)
  await assert.rejects(failing((n) => { delete n[DSH].versions['0.4.0-rc.2'].engines }), /no usable engines\.node/)
})

/** A copy of our manifests, and a stand-in for npm that writes the lockfile a correct update leads to. */
function repository(t) {
  const root = mkdtempSync(join(tmpdir(), 'fishball-upstream-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const file of FILES) { mkdirSync(dirname(join(root, file)), { recursive: true }); cpSync(join(ROOT, file), join(root, file)) }
  const read = () => Object.fromEntries(FILES.map((file) => [file, readFileSync(join(root, file), 'utf8')]))
  const lockFile = (folder) => {
    const { dependencies, overrides } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
    const packages = Object.fromEntries(Object.entries({ ...dependencies, ...overrides[CORE] }).map(([name, version]) => [`node_modules/${name}`, { version }]))
    packages['node_modules/koffi'] = { version: '9.9.9', hasInstallScript: true }
    packages['node_modules/new-native'] = { version: '1.0.0', hasInstallScript: true }
    writeFileSync(join(folder, 'package-lock.json'), JSON.stringify({ packages }))
  }
  return { root, read, options: { root, metadata: npm(release), readElectronNode: () => '24.22.3', lockFile } }
}

test('this repository is in step with the recorded metadata', async (t) => {
  const { options, read } = repository(t)
  const before = read()
  assert.deepEqual((await syncUpstream({ ...options, metadata: npm() })).changes, [])
  assert.deepEqual(read(), before)
})

test('an update reaches every pin, and --check writes none of it', async (t) => {
  const { options, read } = repository(t)
  const before = read()
  const report = await syncUpstream({ ...options, check: true })
  assert.ok(report.changes.some((line) => line.includes('0.4.0-rc.2 -> 0.5.0-alpha.1')))
  assert.deepEqual(read(), before)

  const { unapproved } = await syncUpstream(options)
  const after = read()
  const json = Object.fromEntries(Object.entries(after).map(([file, text]) => [file, JSON.parse(text)]))
  assert.deepEqual(json['versions.json'], { ...JSON.parse(before['versions.json']), kernel: '1.6.0', product: '1.6.0', [CORE]: '1.6.0', [DSH]: '0.5.0-alpha.1' })
  assert.equal(json['package.json'].dependencies[DSH], '0.5.0-alpha.1')
  assert.equal(json['package.json'].overrides[CORE]['@deepseek-ai/dsh-tools'], '0.5.0-alpha.1')
  for (const file of MANIFESTS.filter((name) => /^(packages|apps)/.test(name))) assert.equal(json[file].version, '1.6.0', file)
  for (const plugin of ['generic', 'local-agents']) assert.equal(json[`packages/${plugin}/package.json`].engines.dsh, '>=0.5.0-alpha.1 <0.5.1-0')
  assert.deepEqual(new Set(Object.values(json['kernel/profile.json'].dependencies)), new Set(['1.6.0']))
  assert.ok(json['package.json'].allowScripts['koffi@9.9.9'], 'approved before')
  assert.deepEqual(unapproved, ['new-native@1.0.0'], 'reported, not approved')
  // No old version is left in a manifest, and the layout is kept.
  for (const file of MANIFESTS) assert.doesNotMatch(after[file], /1\.5\.0|0\.4\.0-rc\.1/, file)
  assert.match(after['packages/generic/package.json'], /"engines": \{ "dsh": ">=0\.5/)
  assert.deepEqual((await syncUpstream({ ...options, check: true })).changes, [], 'current afterwards')
})

test('any failure leaves the tree as it was', async (t) => {
  const { options, read, root } = repository(t)
  const before = read()
  let writes = 0
  const failures = {
    'incompatible Node': { readElectronNode: () => '22.1.0' },
    'npm cannot resolve': { lockFile: () => { throw new Error('ERESOLVE') } },
    'npm ignored an override': {
      lockFile(folder) {
        options.lockFile(folder)
        const file = join(folder, 'package-lock.json')
        const lock = JSON.parse(readFileSync(file, 'utf8'))
        lock.packages['node_modules/fishball-core/node_modules/@deepseek-ai/dsh-agent'] = { version: '0.1.0' }
        writeFileSync(file, JSON.stringify(lock))
      },
    },
    'disk error half way': { write(...args) { if (++writes === 4) throw new Error('ENOSPC'); writeFileSync(...args) } },
  }
  for (const [name, failure] of Object.entries(failures)) {
    await assert.rejects(syncUpstream({ ...options, ...failure }), undefined, name)
    assert.deepEqual(read(), before, name)
  }
  assert.ok(root !== ROOT)
})

test('a kernel whose versions do not fit together is refused', () => {
  const problem = (kernel, core, connector = core) => versionProblem({ kernel, core, connector })
  assert.match(problem('1.5.0', '1.4.0'), /1\.5\.0, tested with fishball-core 1\.4\.0.*sync:upstream/)
  assert.match(problem('1.4.0', '1.5.0'), /1\.4\.0, tested with fishball-core 1\.5\.0/)
  assert.match(problem('1.5.0', '1.5.1'), /1\.5\.0, tested with fishball-core 1\.5\.1/)
  assert.match(problem('1.5.0', '1.5.0', '1.4.0'), /dsh-agent-connector is 1\.4\.0/)
  assert.match(versionProblem({ core: '1.5.0', connector: '1.4.0' }), /one version/)
  assert.equal(problem('1.5.0', '1.5.0'), undefined)
  assert.equal(problem('1.5.1', '1.5.0'), undefined, 'changes of our own')
})

test('the pins of this repository fit together', () => {
  // Fishball gives its token to no connector that is older than what it needs, so with two versions the local DSH may never connect.
  const read = (file) => JSON.parse(readFileSync(join(ROOT, file), 'utf8'))
  const { dependencies } = read('package.json')
  const { packages } = read('package-lock.json')
  const found = [
    dependencies['fishball-core'], dependencies['dsh-agent-connector'], read('versions.json')['fishball-core'], read('kernel/profile.json').dependencies['fishball-core'],
    read('kernel/local-dsh.json').dependencies['dsh-agent-connector'], packages['node_modules/fishball-core'].version, packages['node_modules/dsh-agent-connector'].version,
  ]
  assert.deepEqual([...new Set(found)], [dependencies['fishball-core']])
  assert.equal(versionProblem({ kernel: read('versions.json').kernel, core: found[0], connector: found[1] }), undefined)
})

test('helpers', () => {
  const { allowScripts, unapproved } = approveScripts({ '@a/b@1.0.0': true, 'gone@1.0.0': true }, {
    packages: { 'node_modules/@a/b': { version: '2.0.0', hasInstallScript: true }, 'node_modules/x/node_modules/@a/b': { version: '3.0.0', hasInstallScript: true } },
  })
  assert.deepEqual([allowScripts, unapproved], [{ '@a/b@2.0.0': true, '@a/b@3.0.0': true }, []])
  assert.equal(render('{ "a": "1" }', { a: '1' }, { a: '1', b: '2' }), '{\n  "a": "1",\n  "b": "2"\n}\n', 'new keys fall back to plain JSON')
})
