/**
 * How the app gets its kernel: the real update process with npm's real installer library, and a registry on this computer. The
 * kernels are small stand-ins that answer the check as docs/KERNEL.md says. No network. Needs `npm run build`.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { kernelRegistry } from '../../../scripts/lib/kernel-registry.mjs'
import { integrityOf } from '../../../scripts/lib/packages.mjs'
import { isWanted } from '../src/installer.mjs'
import { appPaths } from '../src/paths.mjs'
import { bareEnvironment } from '../src/platform.mjs'
import { chooseKernel, findRuntime, HOST, readFailed } from '../src/runtimes.mjs'
import { CORE, DSH, KERNEL, NPM, pairId } from '../src/versions.mjs'

const APP = fileURLToPath(new URL('..', import.meta.url))
const HELPER = 'fishball-test-helper'

function tempFolder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fishball-download-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}

/** @param {Record<string, string>} files */
function pack(t, files) {
  const dir = tempFolder(t)
  for (const [name, content] of Object.entries(files)) { mkdirSync(dirname(join(dir, 'package', name)), { recursive: true }); writeFileSync(join(dir, 'package', name), content) }
  return execFileSync('tar', ['-czf', '-', '-C', dir, 'package'], { maxBuffer: 1e8 })
}

/** Answers the check like a kernel. `{problems}` and what it does before that can be set. */
const host = ({ problems = [], before = '' }) => `
import { createServer } from 'node:http'
${before}
const server = createServer((request, response) => {
  if (request.url.startsWith('/?token=')) { response.writeHead(302, { 'set-cookie': 'login=yes; HttpOnly', location: '/' }); return response.end() }
  if (request.url === '/api/test') { response.writeHead(request.headers.cookie === 'login=yes' ? 200 : 401); return response.end() }
  response.end('<script src="/a-plugin.js"></script>')
})
process.on('message', (message) => { if (message === 'fishball-check') process.send({ problems: ${JSON.stringify(problems)}, route: '/api/test', page: ['a-plugin'] }) })
process.on('disconnect', () => process.exit())
server.listen(0, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port + '/?token=synthetic'))
`

/** Third-party packages, and kernels that need them. */
function world(t) {
  const helper = pack(t, { 'package.json': JSON.stringify({ name: HELPER, version: '1.0.0', scripts: { install: 'touch ran' } }), 'large.bin': Buffer.alloc(300_000).fill(Math.random().toString(36)).toString() })
  const dsh = pack(t, { 'package.json': JSON.stringify({ name: DSH, version: '0.4.0', dependencies: { [HELPER]: '1.0.0' } }), 'lib/bin.js': '' })
  const path = (name) => `${name}/-/${name.split('/').at(-1)}-${name === DSH ? '0.4.0' : '1.0.0'}.tgz`
  const entry = (name, data, more) => ({ version: name === DSH ? '0.4.0' : '1.0.0', resolved: NPM + path(name), integrity: integrityOf(data), ...more })
  return {
    packages: { [path(HELPER)]: helper, [path(DSH)]: dsh },
    core(version, more) {
      const manifest = { name: CORE, version, engines: { dsh: '^0.4.0' }, dependencies: { 'core-part': '1.0.0' }, bundleDependencies: ['core-part'], ...more }
      return { manifest, data: pack(t, { 'package.json': JSON.stringify(manifest), 'node_modules/core-part/package.json': '{"name":"core-part","version":"1.0.0"}' }) }
    },
    helper: path(HELPER),
    kernel(version, { needs = '1', core = '>=1', change = () => {}, manifest: more, ...behaviour } = {}) {
      const lock = {
        name: KERNEL, version, lockfileVersion: 3, requires: true,
        packages: {
          '': { name: KERNEL, version, dependencies: { [DSH]: '0.4.0' } },
          [`node_modules/${DSH}`]: entry(DSH, dsh, { dependencies: { [HELPER]: '1.0.0' } }),
          [`node_modules/${HELPER}`]: entry(HELPER, helper, { hasInstallScript: true }),
        },
      }
      change(lock.packages)
      const manifest = {
        name: KERNEL, version, type: 'module', engines: { node: '>=20', 'fishball-desktop': needs, [CORE]: core }, dependencies: { [DSH]: '0.4.0' },
        fishballDesktop: { sizes: { [`${process.platform}-${process.arch}`]: { download: helper.length + dsh.length, installed: 1e6 } } }, ...more,
      }
      return { manifest, data: pack(t, { 'package.json': JSON.stringify(manifest), 'kernel-lock.json': JSON.stringify(lock), [HOST]: host(behaviour) }) }
    },
  }
}

/** What a kernel is called with the core of these tests. */
const id = (kernel, core = '1.0.0') => pairId(core, kernel)

/** A home and a registry. `run` starts the update process as the app does. */
async function setUp(t, make, makeCores = ({ core }) => ({ '1.0.0': core('1.0.0') })) {
  const packages = world(t)
  const registry = await kernelRegistry({ kernels: make(packages), cores: makeCores(packages) }, { packages: packages.packages })
  t.after(() => registry.close())
  const home = tempFolder(t)
  const env = { ...bareEnvironment(), HOME: home, TMPDIR: tmpdir() }
  const paths = appPaths(env)
  mkdirSync(paths.root, { recursive: true })
  const run = async (task = {}, { onMessage = () => {}, ...more } = {}) => {
    const seen = []
    const child = spawn(process.execPath, [join(APP, 'src/update-worker.mjs')], {
      cwd: paths.root, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { ...env, FISHBALL_UPDATE: JSON.stringify({ app: APP, registry: `${registry.url}/`, build: 'app', mode: 'first', ...task }), ...more },
    })
    let log = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { log += chunk })
    child.on('message', (message) => { seen.push(message); onMessage(message, child) })
    await new Promise((done) => child.once('close', done))
    return { ...seen.at(-1), kinds: [...new Set(seen.map(({ kind }) => kind))].join(' '), log }
  }
  const partials = () => (existsSync(paths.runtimes) ? readdirSync(paths.runtimes) : []).filter((name) => name.startsWith('.'))
  return { ...packages, registry, paths, run, partials, chosen: () => chooseKernel(paths, 'app')?.id }
}

test('a first start downloads the newest kernel that this app can use, checks it and runs it', async (t) => {
  const { registry, paths, run, chosen, partials } = await setUp(t, ({ kernel }) => ({ '2.0.0': kernel('2.0.0'), '2.1.0': kernel('2.1.0'), '3.0.0': kernel('3.0.0', { needs: '2' }) }))
  const result = await run()
  assert.equal(result.kind, 'staged', result.log)
  assert.deepEqual([result.version, result.kinds, chosen(), partials()], [id('2.1.0'), 'downloading checking staged', id('2.1.0'), []])
  const { folder, dsh } = findRuntime(paths, id('2.1.0'))
  assert.equal(dsh, '0.4.0')
  assert.ok(existsSync(join(folder, 'node_modules', HELPER, 'large.bin')))
  assert.ok(!existsSync(join(folder, 'node_modules', HELPER, 'ran')), 'no install script runs')
  assert.equal(registry.files.length, 4)

  // Once more, because something is broken in it. What was downloaded is still there, and is checked by its hash.
  rmSync(join(folder, 'node_modules', HELPER), { recursive: true })
  registry.files.length = 0
  assert.equal((await run({ mode: 'again' })).kind, 'staged')
  assert.ok(existsSync(join(folder, 'node_modules', HELPER, 'large.bin')))
  assert.deepEqual(registry.files, [])
})

test('when downloading it again fails, the copy that is there can still be used', async (t) => {
  const { registry, paths, kernel, run, chosen } = await setUp(t, ({ kernel: make }) => ({ '2.0.0': make('2.0.0'), '2.1.0': make('2.1.0') }))
  assert.equal((await run()).version, id('2.1.0'))
  writeFileSync(paths.currentFile, JSON.stringify({ current: id('2.1.0'), ready: true, data: id('2.1.0') }))
  const good = registry.kernels['2.1.0']
  for (const [bad, kind] of [[kernel('2.1.0', { problems: ['it was slow this once'] }), 'unfit'], [{ ...good, dist: { integrity: integrityOf(Buffer.from('other')) } }, 'package']]) {
    registry.kernels['2.1.0'] = bad
    const result = await run({ mode: 'again' })
    assert.deepEqual([result.kind, result.version], [kind, id('2.1.0')], result.log)
    assert.deepEqual([chosen(), readFailed(paths, 'app')], [id('2.1.0'), {}], 'Keep the Current One opens it')
  }
  registry.kernels['2.1.0'] = good
  assert.equal((await run({ mode: 'again' })).kind, 'staged')
})

test('when the newest kernel fails its check, the one before it is taken, but never one that is older than the data', async (t) => {
  const { registry, paths, kernel, run, chosen } = await setUp(t, ({ kernel: make }) => ({ '2.0.0': make('2.0.0'), '2.1.0': make('2.1.0'), '2.2.0': make('2.2.0', { problems: ['computer use is not off: ui-cua'] }) }))
  assert.deepEqual([(await run()).version, chosen(), readFailed(paths, 'app')], [id('2.1.0'), id('2.1.0'), { [id('2.2.0')]: { build: 'app', reason: 'unfit' } }])

  // The user's data was used by 2.1.0. If that is gone, 2.0.0 is no way out.
  const { current } = JSON.parse(readFileSync(paths.currentFile, 'utf8'))
  writeFileSync(paths.currentFile, JSON.stringify({ current, ready: true, data: id('2.1.0') }))
  rmSync(join(paths.runtimes, id('2.1.0')), { recursive: true })
  registry.kernels['2.1.0'] = kernel('2.1.0', { before: 'process.exit(3)' })
  const { kind, version, log } = await run()
  assert.deepEqual([kind, version, chosen()], ['unfit', id('2.1.0'), undefined], log)
  assert.match(log, /ended with code 3/)

  registry.kernels['2.3.0'] = kernel('2.3.0')
  registry.latest = '2.3.0'
  assert.equal((await run()).version, id('2.3.0'), 'a repaired one helps at once')
})

test('a download that is cut short goes on where it was', async (t) => {
  const { registry, run, chosen, partials } = await setUp(t, ({ kernel }) => ({ '2.0.0': kernel('2.0.0') }))
  registry.hang = 'half'
  const broken = await run()
  assert.deepEqual([broken.kind, chosen(), partials()], ['error', undefined, []], broken.log)
  registry.hang = undefined
  registry.speed = 60_000
  // The app is quit in the middle.
  const stopped = await run({}, { onMessage: ({ kind }, child) => { if (kind === 'downloading') setTimeout(() => child.kill('SIGTERM'), 300) } })
  assert.notEqual(stopped.kind, 'staged')
  assert.equal(chosen(), undefined)
  registry.speed = undefined
  registry.files.length = 0
  const result = await run()
  assert.equal(result.kind, 'staged', result.log)
  assert.ok(!registry.files.some((path) => path.startsWith(KERNEL)), 'the kernel package was there already')
  assert.ok(!registry.files.some((path) => path.startsWith(CORE)), 'and the core')
  assert.deepEqual(partials(), [])
})

test('a new core comes without a new kernel, and nothing else is downloaded for it', async (t) => {
  const { registry, paths, core, kernel, run, chosen, partials } = await setUp(t, ({ kernel: make }) => ({ '2.0.0': make('2.0.0', { core: '^1.0.0' }) }))
  await run()
  const active = { mode: 'update', active: id('2.0.0') }
  registry.files.length = 0
  registry.cores['1.1.0'] = core('1.1.0')
  registry.latestCore = '1.1.0'
  const result = await run(active)
  assert.deepEqual([result.kind, result.version, chosen(), registry.files], ['staged', id('2.0.0', '1.1.0'), id('2.0.0', '1.1.0'), [`${CORE}/-/${CORE}-1.1.0.tgz`]], result.log)
  const { packages } = findRuntime(paths, chosen())
  assert.equal(JSON.parse(readFileSync(join(packages, CORE, 'package.json'), 'utf8')).version, '1.1.0')
  assert.ok(existsSync(join(packages, CORE, 'node_modules/core-part/package.json')) && existsSync(join(packages, HELPER, 'large.bin')))
  assert.deepEqual(partials(), [])

  // Cut short, and then without a network: what runs is as it was.
  registry.cores['1.2.0'] = core('1.2.0')
  registry.latestCore = '1.2.0'
  registry.hang = 'files'
  const later = { mode: 'update', active: chosen() }
  await run(later, { onMessage: ({ kind }, child) => { if (kind === 'staging') setTimeout(() => child.kill('SIGTERM'), 500) } })
  registry.hang = undefined
  assert.deepEqual([chosen(), findRuntime(paths, id('2.0.0', '1.2.0'))], [id('2.0.0', '1.1.0'), undefined])

  // One that the kernel does not know waits for a kernel, and then both come at once.
  registry.cores['2.0.0'] = core('2.0.0')
  registry.latestCore = '2.0.0'
  assert.equal((await run(later)).version, id('2.0.0', '1.2.0'))
  assert.equal((await run({ mode: 'update', active: id('2.0.0', '1.2.0') })).kind, 'current')
  registry.kernels['2.1.0'] = kernel('2.1.0', { core: '^2.0.0' })
  registry.latest = '2.1.0'
  assert.equal((await run({ mode: 'update', active: id('2.0.0', '1.2.0') })).version, id('2.1.0', '2.0.0'))
})

test('a new kernel never brings an older core with it', async (t) => {
  const { registry, kernel, run, chosen } = await setUp(t, ({ kernel: make }) => ({ '2.0.0': make('2.0.0') }), ({ core }) => ({ '1.0.0': core('1.0.0'), '1.1.0': core('1.1.0') }))
  await run()
  const now = id('2.0.0', '1.1.0')
  assert.equal(chosen(), now)
  registry.kernels['2.1.0'] = kernel('2.1.0', { core: '~1.0.0' })
  registry.latest = '2.1.0'
  assert.deepEqual([(await run({ mode: 'update', active: now })).kind, chosen()], ['current', now])
})

test('a core that is damaged, or does not bring all that it needs, is refused, and a first start takes the one before it', async (t) => {
  const { registry, paths, core, run, chosen } = await setUp(t, ({ kernel: make }) => ({ '2.0.0': make('2.0.0') }), ({ core: make }) => ({ '1.0.0': make('1.0.0'), '1.1.0': make('1.1.0', { dependencies: { 'core-part': '1.0.0', 'not-inside': '1.0.0' } }) }))
  const result = await run()
  assert.deepEqual([result.kind, chosen(), readFailed(paths, 'app')], ['staged', id('2.0.0'), { [id('2.0.0', '1.1.0')]: { build: 'app', reason: 'unfit' } }], result.log)
  assert.match(result.log, /1\.1\.0 does not bring not-inside/)
  const good = core('1.2.0')
  registry.latestCore = '1.2.0'
  for (const [bad, kind] of [
    [{ ...good, dist: { integrity: integrityOf('something else') } }, 'package'], [{ ...good, dist: { integrity: undefined } }, 'unfit'],
    // What is in the package is not what npm said about it.
    [{ manifest: good.manifest, data: core('1.2.0', { engines: { dsh: '^0.5.0' } }).data }, 'unfit'], [{ manifest: good.manifest, data: core('1.2.0', { name: 'another' }).data }, 'unfit'],
  ]) {
    registry.cores['1.2.0'] = bad
    const { kind: how, log } = await run({ mode: 'update', active: id('2.0.0'), force: true })
    assert.deepEqual([how, chosen()], [kind, id('2.0.0')], log)
  }
  registry.cores['1.2.0'] = good
  assert.equal((await run({ mode: 'update', active: id('2.0.0'), force: true })).kind, 'staged')
})

test('a bad kernel does not keep a first start from the one before it', async (t) => {
  const { run, chosen } = await setUp(t, ({ kernel }) => ({ '2.0.0': kernel('2.0.0'), '2.1.0': kernel('2.1.0', { problems: ['synthetic'] }) }), ({ core }) => ({ '1.0.0': core('1.0.0'), '1.1.0': core('1.1.0') }))
  const { kind, log } = await run()
  assert.deepEqual([kind, chosen()], ['staged', id('2.0.0', '1.1.0')], log)
})

test('without npm there is a plain error, and the kernel is not blamed', async (t) => {
  const { registry, paths, run } = await setUp(t, ({ kernel }) => ({ '2.0.0': kernel('2.0.0') }))
  registry.close()
  assert.equal((await run()).kind, 'error')
  assert.deepEqual(readFailed(paths, 'app'), {})
})

test('a package that is not what the kernel names is refused', async (t) => {
  const { registry, paths, kernel, run, chosen, packages, helper } = await setUp(t, ({ kernel: make }) => ({ '2.0.0': make('2.0.0') }))
  const kept = packages[helper]
  packages[helper] = pack(t, { 'package.json': JSON.stringify({ name: HELPER, version: '1.0.0' }) })
  const changed = await run()
  assert.deepEqual([changed.kind, chosen()], ['package', undefined], changed.log)
  packages[helper] = kept
  assert.equal((await run()).kind, 'package', 'not tried again by itself')
  assert.equal((await run({ force: true })).kind, 'staged', 'but when the user asks')

  const refused = async (made) => {
    rmSync(paths.runtimes, { recursive: true, force: true })
    registry.kernels['2.0.0'] = made
    const { kind, log } = await run({ force: true })
    assert.deepEqual([kind, chosen()], ['unfit', undefined], log)
    return log
  }
  assert.match(await refused(kernel('2.0.0', { change: (list) => { list[`node_modules/${HELPER}`].resolved = 'https://evil.test/x.tgz' } })), /evil\.test|fishball-test-helper/)
  await refused(kernel('2.0.0', { change: (list) => { delete list[`node_modules/${HELPER}`].integrity } }))
  await refused({ ...kernel('2.0.0'), data: kernel('2.0.0', { manifest: { name: 'another' } }).data })
  // What npm says about the package itself.
  const good = kernel('2.0.0')
  rmSync(paths.runtimes, { recursive: true, force: true })
  registry.kernels['2.0.0'] = { ...good, dist: { integrity: integrityOf('something else') } }
  assert.equal((await run({ force: true })).kind, 'package')
  await refused({ ...good, dist: { integrity: undefined } })
})

test('a kernel for a newer app is only named', async (t) => {
  const { run } = await setUp(t, ({ kernel }) => ({ '3.0.0': kernel('3.0.0', { needs: '2' }) }))
  const { kind, version } = await run()
  assert.deepEqual([kind, version], ['shell', '3.0.0'])
})

test('a full disk is said with numbers before anything is downloaded', async (t) => {
  const { registry, run } = await setUp(t, ({ kernel }) => ({ '2.0.0': kernel('2.0.0', { manifest: { fishballDesktop: { sizes: { [`${process.platform}-${process.arch}`]: { download: 1e6, installed: 1e18 } } } } }) }))
  const { kind, needed, free } = await run()
  assert.equal(kind, 'space')
  assert.ok(needed > 1e18 && free > 0 && free < needed)
  assert.equal(registry.files.length, 2, 'only the kernel package itself and the core')
})

test('a folder that cannot be used is not called a problem with the network', async (t) => {
  const { paths, run } = await setUp(t, ({ kernel }) => ({ '2.0.0': kernel('2.0.0') }))
  rmSync(paths.runtimes, { recursive: true, force: true })
  mkdirSync(paths.root, { recursive: true })
  writeFileSync(paths.runtimes, '')
  const { kind, folder } = await run()
  assert.deepEqual([kind, folder], ['folder', paths.root])
})

test('an update brings only what is newer, and leaves the running kernel alone', async (t) => {
  const { registry, paths, kernel, run, chosen } = await setUp(t, ({ kernel: make }) => ({ '2.0.0': make('2.0.0') }))
  await run()
  const active = { mode: 'update', active: id('2.0.0') }
  assert.equal((await run(active)).kind, 'current')
  registry.kernels['2.1.0'] = kernel('2.1.0', { problems: ['did not load: fishball-core'] })
  registry.latest = '2.1.0'
  assert.deepEqual([(await run(active)).kind, chosen()], ['unfit', id('2.0.0')])
  registry.files.length = 0
  const again = await run(active)
  assert.deepEqual([again.kind, again.known, registry.files], ['unfit', true, []], 'one download is enough to know')
  registry.kernels['2.1.1'] = kernel('2.1.1')
  registry.latest = '2.1.1'
  const result = await run(active)
  assert.deepEqual([result.kinds, chosen()], ['staging downloading checking staged', id('2.1.1')], result.log)
  assert.equal((await run(active)).known, true, 'ready since the last look')
})

test('only what is for this computer is counted', () => {
  const mac = { platform: 'darwin', arch: 'arm64' }
  assert.ok(isWanted({}, mac) && isWanted({ os: ['darwin'], cpu: ['arm64'] }, mac) && isWanted({ os: ['!win32'] }, mac))
  assert.ok(!isWanted({ os: ['linux'] }, mac) && !isWanted({ cpu: ['x64'] }, mac) && !isWanted({ os: ['!darwin'] }, mac) && !isWanted({ inBundle: true }, mac))
})

/** One of the two repositories with a test build on GitHub, which answers with another address, as there. */
async function github(t, builds) {
  const files = {}
  const asked = []
  const server = createServer((request, response) => {
    asked.push(request.url)
    const [, moved, path] = /^(\/moved)?(.*)$/.exec(request.url)
    response.writeHead(!files[path] ? 404 : moved ? 200 : 302, files[path] && !moved ? { location: `/moved${path}` } : {})
    response.end(moved ? files[path] : '')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => { server.closeAllConnections(); server.close() })
  const put = ({ manifest, data }, entry, format = 1) => {
    const at = `/${manifest.name === CORE ? 'dsh-fishball' : 'fishball-desktop'}/releases/download/staging-build/`
    files[`${at}package.tgz`] = data
    files[`${at}staging.json`] = JSON.stringify({ format, files: { [manifest.name]: { file: 'package.tgz', version: manifest.version, integrity: integrityOf(data), size: data.length, ...entry } } })
  }
  for (const build of builds) put(build)
  return { url: `http://127.0.0.1:${server.address().port}/`, files, asked, put }
}
const T1 = { core: '2.0.0-staging.20270102093000.1a2b3c4-5d6e7f8', kernel: '2.0.0-staging.20270102100000.9f8e7d6-5d6e7f8' }
const T2 = '2.0.0-staging.20270103093000.2b3c4d5-5d6e7f8'

test('a test version comes from GitHub, by its hash, and never without the switch', async (t) => {
  const { kernel, core, paths, run, registry } = await setUp(t, ({ kernel }) => ({ '1.0.0': kernel('1.0.0', { core: '^1.0.0' }) }))
  const active = id('1.0.0')
  const { url, put, asked, files } = await github(t, [core(T1.core), kernel(T1.kernel, { core: '^2.0.0' })])
  assert.equal((await run()).version, active)
  assert.equal((await run({ mode: 'update', active })).kind, 'current')
  assert.deepEqual(asked, [])

  const first = pairId(T1.core, T1.kernel)
  const before = registry.asked
  const result = await run({ mode: 'update', active, builds: url })
  assert.deepEqual([result.kind, result.version], ['staged', first], result.log)
  assert.equal(registry.asked, before, 'npm is not asked for versions')
  assert.equal(findRuntime(paths, first).id, first)
  assert.ok(readdirSync(paths.runtimes).every((name) => name.length <= 'current.json'.length), 'short names, for Windows')
  assert.equal((await run({ mode: 'update', active: first, builds: url })).kind, 'current')

  // Another build under the same address: the old file is not taken from what was kept.
  put(core(T2))
  assert.equal((await run({ mode: 'update', active: first, builds: url })).version, pairId(T2, T1.kernel))

  // In the middle of a change the hash is not the file's. It is asked for again, and the version is not written off.
  const next = core('2.0.0-staging.20270104093000.3c4d5e6-5d6e7f8')
  put(next, { integrity: `sha512-${Buffer.alloc(64, 7).toString('base64')}` })
  const waiting = run({ mode: 'update', active: first, builds: url, changesMs: 3_000 }, { onMessage: ({ kind }) => { if (kind === 'staging') setTimeout(put, 1_500, next) } })
  assert.equal((await waiting).version, pairId(next.manifest.version, T1.kernel))

  for (const name of Object.keys(files)) if (name.startsWith('/dsh-fishball')) delete files[name]
  assert.equal((await run({ mode: 'update', active, builds: url })).kind, 'none', 'nothing was pushed there yet')
  put(next, {}, 2)
  assert.equal((await run({ mode: 'update', active, builds: url })).kind, 'none', 'a format that this app does not know')
})

test('a test version that needs a newer app is told apart from a broken one', async (t) => {
  const { kernel, core, run, paths } = await setUp(t, ({ kernel }) => ({ '1.0.0': kernel('1.0.0') }))
  const { url, put } = await github(t, [core(T1.core), kernel(T1.kernel, { needs: '2' })])
  const active = id('1.0.0')
  assert.equal((await run({ mode: 'update', active, builds: url })).kind, 'shell')
  put(kernel('2.0.0-staging.20270103100000.aaaaaaa-5d6e7f8', { problems: ['it is broken'] }))
  assert.equal((await run({ mode: 'update', active, builds: url })).kind, 'unfit')
  assert.ok(Object.values(readFailed(paths, 'app')).every(({ reason }) => ['shell', 'unfit'].includes(reason)))
})
