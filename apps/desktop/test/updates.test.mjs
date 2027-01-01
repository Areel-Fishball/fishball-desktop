/** Kernel updates without Electron and without a network: choosing, state files, starting and texts. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statfsSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { mock, test } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { startKernel } from '../src/boot.mjs'
import { composeProblems, runningProblems } from '../../../kernel/compose.mjs'
import { askPage } from '../src/navigation.mjs'
import { appPaths } from '../src/paths.mjs'
import {
  chooseKernel, cleanUp, findRuntime, HOST, markVerified, PARTIAL, publish, readFailed, setCurrent, setFailed, useKernel,
} from '../src/runtimes.mjs'
import { fileTrouble } from '../src/platform.mjs'
import { pageFor } from '../src/setup.mjs'
import { createUpdates, statusText, textsFor } from '../src/updates.mjs'
import { CORE, differences, DSH, goTogether, isExact, isNewer, KERNEL, lockProblems, nameOf, partsOf, selectPairs } from '../src/versions.mjs'
import { registryUrl, startWorker, systemProxy } from '../src/worker.mjs'

const BUILD = 'this-build'
const write = (file, content) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content)) }

/** `id`: a core and a kernel, or one version for both. */
function putKernel(folder, id, needs = '1') {
  const { core, kernel } = partsOf(id)
  write(join(folder, 'package.json'), { name: KERNEL, version: kernel, engines: { node: '>=24', 'fishball-desktop': needs, [CORE]: '>=1' }, dependencies: { [DSH]: '0.4.0' } })
  write(join(folder, 'node_modules', CORE, 'package.json'), { name: CORE, version: core, engines: { dsh: '^0.4.0' } })
  write(join(folder, HOST), '')
  write(join(folder, 'node_modules', DSH, 'package.json'), { version: '0.4.0' })
  write(join(folder, 'node_modules', DSH, 'lib/bin.js'), '')
}

/** A home with DSH data that says who wrote it last, as an app from before the kernel packages leaves it. */
function setUp(t, parent = tmpdir()) {
  const home = realpathSync(mkdtempSync(join(parent, 'fishball-updates-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const paths = appPaths({ HOME: home })
  const data = join(paths.dshHome, 'data')
  write(data, 'old')
  return {
    home, paths, data,
    add(id) {
      const folder = join(paths.runtimes, id)
      putKernel(folder, id)
      markVerified(folder, id)
      return id
    },
    read: () => readFileSync(data, 'utf8'),
    state: () => JSON.parse(readFileSync(paths.currentFile, 'utf8')),
  }
}

const document = (latest, versions, make) => ({ 'dist-tags': { latest }, versions: Object.fromEntries(Object.entries(versions).map(([version, more]) => [version, make(more)])) })
const kernelsOn = (latest, versions) => document(latest, versions, ({ needs = '1', core = '>=1', dsh = '0.4.0-rc.2', ...more }) => ({ engines: { node: '^24.22.3', 'fishball-desktop': needs, [CORE]: core }, dependencies: { [DSH]: dsh }, ...more }))
const coresOn = (latest, versions) => document(latest, versions, ({ dsh = '>=0.4.0-rc.1 <0.4.1-0', kernel, ...more }) => ({ engines: { node: '>=22.14', dsh, ...kernel && { [KERNEL]: kernel } }, ...more }))
const chosen = (kernels, cores) => { const { usable, shell } = selectPairs(kernels, cores, '24.22.3'); return [usable.join(' '), shell ?? ''].join(' | ') }
/** With one core that goes with all of them. */
const select = (latest, versions) => chosen(kernelsOn(latest, versions), coresOn('1.0.0', { '1.0.0': {} })).replaceAll('1.0.0_', '')

test('a new core needs no new kernel, and only two that go together are chosen', () => {
  const kernels = kernelsOn('1.5.1', { '1.5.0': { core: '^1.5.0' }, '1.5.1': { core: '^1.5.0' } })
  assert.equal(chosen(kernels, coresOn('1.5.0', { '1.4.0': {}, '1.5.0': {} })), '1.5.0_1.5.1 1.5.0_1.5.0 | ')
  assert.equal(chosen(kernels, coresOn('1.6.0', { '1.5.0': {}, '1.6.0': {}, '1.6.1': {} })), '1.6.0_1.5.1 1.5.0_1.5.1 1.6.0_1.5.0 1.5.0_1.5.0 | ', 'the newest kernel first, with its newest core')
  assert.equal(chosen(kernels, coresOn('2.0.0', { '1.5.0': {}, '2.0.0': {} })), '1.5.0_1.5.1 1.5.0_1.5.0 | ', 'the kernel does not know it')
  assert.equal(chosen(kernels, coresOn('1.6.0', { '1.5.0': {}, '1.6.0': { dsh: '>=0.5.0' } })), '1.5.0_1.5.1 1.5.0_1.5.0 | ', 'it needs a newer DSH')
  assert.equal(chosen(kernels, coresOn('1.6.0', { '1.5.0': {}, '1.6.0': { kernel: '>=1.5.1' } })), '1.6.0_1.5.1 1.5.0_1.5.1 1.5.0_1.5.0 | ', 'it needs a newer kernel')
  assert.equal(chosen(kernels, coresOn('1.5.2', { '1.5.0': {}, '1.5.1': { deprecated: 'broken' }, '1.5.2-rc.1': {}, '1.5.2': { deprecated: 'broken' } })), '1.5.0_1.5.1 1.5.0_1.5.0 | ')
  assert.throws(() => chosen(kernels, coresOn('1.5.0', { '1.4.0': {} })), /no latest version of fishball-core/)
  const kernel = { version: '1.5.0', engines: { [CORE]: '^1.5.0' }, dependencies: { [DSH]: '0.4.0' } }
  const core = { version: '1.5.0', engines: { dsh: '^0.4.0' } }
  assert.ok(goTogether(core, kernel, '24.22.3'))
  for (const [c, k] of [[{ ...core, engines: {} }, kernel], [undefined, kernel], [core, { ...kernel, engines: {} }], [core, { ...kernel, dependencies: { [DSH]: '^0.4.0' } }], [{ ...core, engines: { dsh: '^0.4.0', node: '>=26' } }, kernel], [{ ...core, engines: { dsh: '^0.4.0', [KERNEL]: 'x y' } }, kernel]]) {
    assert.equal(goTogether(c, k, '24.22.3'), false, JSON.stringify([c, k]))
  }
})

test('a core and a kernel have one name, and one is newer only when neither of the two is older', () => {
  assert.deepEqual(partsOf('1.6.0_1.5.0'), { core: '1.6.0', kernel: '1.5.0' })
  assert.deepEqual(partsOf('1.4.0'), { core: '1.4.0', kernel: '1.4.0' }, 'from before 1.5.0')
  for (const bad of ['1.5.0_', '_1.5.0', '1.5.0_1.5.0_1.5.0', '1.4.0__dsh-0.3.0', '1.5.0_../x', undefined, 7]) assert.equal(partsOf(bad), undefined, String(bad))
  assert.ok(isNewer('1.6.0_1.5.0', '1.5.0_1.5.0') && isNewer('1.5.0_1.5.1', '1.5.0') && isNewer('1.5.0_1.5.0', '1.4.0'))
  for (const [a, b] of [['1.5.0_1.5.0', '1.5.0'], ['1.6.0_1.5.0', '1.5.0_1.5.1'], ['1.5.0_1.5.1', '1.6.0_1.5.0']]) assert.equal(isNewer(a, b), false, `${a} ${b}`)
  assert.deepEqual([nameOf('1.5.0_1.5.0'), nameOf('1.6.0_1.5.0'), nameOf('1.6.0_1.5.0', true)], ['1.5.0', '1.6.0 (kernel 1.5.0)', '1.6.0（内核 1.5.0）'])
})

test('the newest kernel for this app is chosen, and a newer one that needs another app is named', () => {
  assert.equal(select('1.5.1', { '1.5.0': {}, '1.5.1': {}, '1.5.10': {} }), '1.5.1 1.5.0 | ', 'what is above latest is still being tried')
  assert.equal(select('1.6.0', { '1.5.0': {}, '1.5.10': {}, '1.6.0': { needs: '2' } }), '1.5.10 1.5.0 | 1.6.0')
  assert.equal(select('1.6.0', { '1.5.0': {}, '1.6.0': { engines: { node: '>=26', 'fishball-desktop': '1', [CORE]: '>=1' } } }), '1.5.0 | 1.6.0')
  assert.equal(select('1.5.2', { '1.5.0': {}, '1.5.1': { deprecated: 'broken' }, '1.5.2-beta.1': {}, '1.5.2': { deprecated: 'broken' } }), '1.5.0 | ')
  for (const needs of [undefined, '', '0', '-1', '1.5', 'x', '>=1', 1.5]) assert.equal(select('1.5.0', { '1.5.0': { engines: { node: '>=24', 'fishball-desktop': needs, [CORE]: '>=1' } } }), ' | 1.5.0', String(needs))
  assert.throws(() => select('1.5.0', { '1.4.0': {} }), /no latest version/)
})

test('versions from the registry are checked before they become a path', () => {
  assert.ok(isExact('2.0.0') && isNewer('2.0.10', '2.0.9') && !isNewer('2.0.0', '2.0.0'))
  for (const bad of ['../../x', '1.0.0/../..', 'v1.0.0', '1.0', '', undefined, null, `1.0.0-${'a'.repeat(99)}`]) {
    assert.equal(isExact(bad), false)
    assert.throws(() => select(bad, { [bad]: {} }))
  }
  assert.equal(select('1.5.0', { '1.5.0': {}, 'v1.4.0': {}, '../1.3.0': {} }), '1.5.0 | ')
})

test('only packages from npm with a strong hash are in the list of a kernel', () => {
  const good = { version: '1.0.0', resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz', integrity: 'sha512-eA==' }
  const problems = (packages) => lockProblems({ lockfileVersion: 3, packages }).length
  assert.equal(problems({ '': {}, 'node_modules/a': good, 'node_modules/@b/c/node_modules/a': good, 'node_modules/own': { inBundle: true } }), 0)
  for (const change of [{ integrity: undefined }, { integrity: 'sha1-x' }, { resolved: 'https://evil.test/a.tgz' }, { resolved: 'https://registry.npmjs.org.evil.test/a.tgz' }, { resolved: 'git+ssh://git@github.com/a/a.git#1' }, { link: true }]) {
    assert.equal(problems({ 'node_modules/a': { ...good, ...change } }), 1, JSON.stringify(change))
  }
  for (const path of ['../a', 'node_modules/../../a', 'node_modules/..', 'kernel', '/etc/a']) assert.equal(problems({ [path]: good }), 1, path)
  assert.equal(lockProblems(undefined).length, 1)
  assert.equal(lockProblems({ lockfileVersion: 2, packages: {} }).length, 1)

  const lock = { packages: { '': {}, 'node_modules/a': good, 'node_modules/b': { ...good, optional: true } } }
  assert.deepEqual(differences(lock, { packages: { 'node_modules/a': good } }), [])
  assert.deepEqual(differences(lock, { packages: { 'node_modules/a': { version: '1.0.1' }, 'node_modules/c': good } }), ['not as listed: node_modules/a', 'not as listed: node_modules/c'])
  assert.deepEqual(differences(lock, { packages: {} }), ['missing: node_modules/a'])
})

test('another registry must be on this computer', () => {
  assert.equal(registryUrl('http://127.0.0.1:4873/x'), 'http://127.0.0.1:4873/')
  for (const url of [undefined, '', 'nonsense', 'https://evil.test', 'http://127.0.0.1.evil.test', 'http://localhost:1', 'http://10.0.0.1', 'file:///tmp']) {
    assert.equal(registryUrl(url), 'https://registry.npmjs.org/')
  }
})

test('a download that cannot even write its log says so', async (t) => {
  const { home } = setUp(t)
  writeFileSync(join(home, 'file'), '')
  const root = join(home, 'file/data')
  const seen = []
  const worker = startWorker({ session: { resolveProxy: async () => 'DIRECT' }, paths: { root, updateLog: join(root, 'update.log') }, appFolder: home, build: 'b', task: { mode: 'first' }, onStatus: (status) => seen.push(status) })
  assert.deepEqual(await worker.closed, { kind: 'folder', folder: root })
  assert.deepEqual(seen, [{ kind: 'folder', folder: root }])
  const refused = (more) => fileTrouble(Object.assign(new Error('refused'), { code: 'EACCES', ...more }))
  assert.deepEqual([refused({ syscall: 'mkdir', path: '/x' }), refused({ syscall: 'connect', address: '1.1.1.1' }), refused({ code: 'EDQUOT' })], ['folder', undefined, 'space'])
})

test('starts the last kernel that was downloaded, else the newest checked one that can read the data', (t) => {
  const { paths, add } = setUp(t)
  const chosen = (build = BUILD) => chooseKernel(paths, build)?.id
  assert.equal(chosen(), undefined, 'nothing downloaded')
  const [first, second] = [add('2.0.0'), add('2.1.0')]
  setCurrent(paths, second)
  assert.equal(chosen(), second)
  setFailed(paths, BUILD, second, 'unfit')
  assert.equal(chosen(), first, 'it did not pass its checks, and has never had the data')
  assert.equal(chosen('newer-build'), second, 'a newer app may try it')
  useKernel(paths, { id: second })
  assert.equal(chosen(), undefined, 'the older one may not be able to read the data')
  setFailed(paths, BUILD, second, undefined)

  // Without a network there must still be a Fishball.
  for (const text of ['', '{', 'null', '[]', '{"current":"../../../etc"}', '{"current":7}', '{"current":"1.3.1__dsh-0.3.0"}']) {
    writeFileSync(paths.currentFile, text)
    assert.equal(chosen(), second, text)
  }
  rmSync(paths.currentFile)
  assert.equal(chosen(), second)
})

test('what is on the disk is used only when neither its core nor its kernel is older than the data', (t) => {
  const { paths, add } = setUp(t)
  const [old, core, kernel, both] = [add('1.5.0_1.5.0'), add('1.6.0_1.5.0'), add('1.5.0_1.5.1'), add('1.6.0_1.5.1')]
  const after = (data, ...failed) => {
    writeFileSync(paths.currentFile, JSON.stringify({ current: 'lost', data }))
    rmSync(paths.failedFile, { force: true })
    for (const id of failed) setFailed(paths, BUILD, id, 'unfit')
    return chooseKernel(paths, BUILD)?.id
  }
  assert.equal(after(old), both)
  assert.equal(after(core, both), core, 'and not the newer kernel with the older core')
  assert.equal(after(kernel, both), kernel)
  assert.equal(after('1.6.1_1.5.0'), undefined)
})

test('a kernel from before 1.5.0, with its core inside, still starts and is then replaced', async (t) => {
  const home = setUp(t)
  const { paths, add } = home
  const folder = join(paths.runtimes, add('1.4.0'))
  write(join(folder, 'package.json'), { name: KERNEL, version: '1.4.0', engines: { node: '>=24', 'fishball-desktop': '1' }, dependencies: { [DSH]: '0.3.0', [CORE]: '1.4.0' }, bundleDependencies: [CORE] })
  writeFileSync(paths.currentFile, JSON.stringify({ current: '1.4.0', ready: true, data: '1.4.0' }))
  assert.deepEqual(await boot(home), { started: ['1.4.0 on old'], withoutPlugins: false })
  setCurrent(paths, add('1.5.0_1.5.0'))
  assert.deepEqual(await boot(home), { started: ['1.5.0_1.5.0 on migrated by 1.4.0'], withoutPlugins: false })
  assert.deepEqual(home.state(), { current: '1.5.0_1.5.0', ready: true, data: '1.5.0_1.5.0' })
  assert.ok(!existsSync(folder))
})

test('a damaged kernel folder is not started', (t) => {
  const { paths, add } = setUp(t)
  const id = add('2.0.0')
  const folder = join(paths.runtimes, id)
  setCurrent(paths, id)
  const damages = {
    'runtime.json': '', [HOST]: undefined, [`node_modules/${DSH}/lib/bin.js`]: undefined, 'package.json': '{"version":"9.9.9"}', [`node_modules/${DSH}/package.json`]: undefined,
    [`node_modules/${CORE}/package.json`]: `{"name":"${CORE}","version":"9.9.9","engines":{"dsh":"^0.4.0"}}`,
  }
  for (const [file, content] of Object.entries(damages)) {
    add('2.0.0')
    assert.ok(findRuntime(paths, id))
    if (content === undefined) rmSync(join(folder, file)); else writeFileSync(join(folder, file), content)
    assert.equal(chooseKernel(paths, BUILD), undefined, file)
  }
  add('2.0.0')
  putKernel(folder, id, '2')
  assert.equal(findRuntime(paths, id), undefined, 'made for another app')
})

/**
 * Runs the real start logic with hosts that only write their name into the data. `broken`: kernels that never become ready, or only
 * without the user's plugins. `useless`: their page loads, but Fishball cannot be used.
 */
async function boot({ paths, data }, { broken = {}, useless = {}, plugins = true, onStart = () => {}, isQuitting = () => false } = {}) {
  const started = []
  let running = 0
  const fails = (list, { id }, { withoutPlugins }) => list[id] === 'always' || (list[id] === 'with plugins' && !withoutPlugins)
  const outcome = await startKernel({
    paths, build: BUILD, isQuitting, hasPlugins: () => plugins, log: () => {},
    async start(kernel, options) {
      assert.equal(running, 0, 'the host before it has stopped')
      running++
      started.push(`${kernel.id}${options.withoutPlugins ? ' without plugins' : ''} on ${existsSync(data) ? readFileSync(data, 'utf8') : 'nothing'}`)
      write(data, `migrated by ${kernel.id}`)
      onStart(started)
      const ready = fails(broken, kernel, options) ? Promise.reject(new Error('synthetic')) : Promise.resolve('http://127.0.0.1:1')
      ready.catch(() => {})
      const works = async () => { if (fails(useless, kernel, options)) throw new Error('useless') }
      return { ready, works, stop: async () => { running = 0 }, exited: new Promise(() => {}) }
    },
    open: async () => {},
  }).catch((error) => error)
  if (outcome instanceof Error) { assert.equal(running, 0, 'nothing is left running'); return { started, error: outcome.message } }
  await cleanUp(paths, outcome.kernel, BUILD)
  return { started, withoutPlugins: outcome.withoutPlugins }
}
/** Two kernels, of which the first was in use and the second is a finished download. */
async function updated(t) {
  const home = setUp(t)
  const [first, second] = [home.add('2.0.0'), home.add('2.1.0')]
  setCurrent(home.paths, first)
  await boot(home)
  setCurrent(home.paths, second)
  return { home, first, second }
}

test('an update that starts keeps the data and removes the kernel before it', async (t) => {
  const { home, first, second } = await updated(t)
  const { paths, state } = home
  mkdirSync(join(paths.runtimes, `${PARTIAL}x`))
  mkdirSync(join(paths.runtimes, 'not ours'))
  // What an app from before the kernel packages had downloaded, and a link that someone has made.
  mkdirSync(join(paths.runtimes, '1.4.0__dsh-0.3.0-rc.5'))
  symlinkSync(home.home, join(paths.runtimes, '0.0.1'))
  assert.deepEqual(state(), { current: second, ready: false, data: first })
  assert.deepEqual(await boot(home), { started: [`${second} on migrated by ${first}`], withoutPlugins: false })
  assert.deepEqual(state(), { current: second, ready: true, data: second })
  assert.deepEqual(readdirSync(paths.runtimes).sort(), ['0.0.1', second, 'current.json', 'not ours'].sort())
})

test('an update that cannot be opened starts once more without the user\'s plugins', async (t) => {
  for (const trouble of ['broken', 'useless']) {
    const { home, first, second } = await updated(t)
    const both = (data) => [`${second} on migrated by ${data}`, `${second} without plugins on migrated by ${second}`]
    const options = { [trouble]: { [second]: 'with plugins' } }
    assert.deepEqual(await boot(home, options), { started: both(first), withoutPlugins: true }, trouble)
    // Until the user has done something about the plugin, the next start is the same. It would be locked out otherwise.
    assert.equal(home.state().ready, false)
    assert.deepEqual(await boot(home, options), { started: both(second), withoutPlugins: true })
    assert.deepEqual(await boot(home), { started: [`${second} on migrated by ${second}`], withoutPlugins: false }, 'the plugin is gone')
    assert.equal(home.state().ready, true)
  }
})

test('an update that cannot be opened without plugins either stays closed, with the data as it is', async (t) => {
  const { home, first, second } = await updated(t)
  const broken = { [second]: 'always' }
  for (const data of [first, second]) {
    assert.deepEqual(await boot(home, { broken }), { started: [`${second} on migrated by ${data}`, `${second} without plugins on migrated by ${second}`], error: 'synthetic' })
  }
  assert.deepEqual(home.state(), { current: second, ready: false, data: second }, 'no older kernel gets the data')
  assert.deepEqual(readFailed(home.paths, BUILD), {}, 'it may be downloaded again')
  assert.deepEqual(await boot(home, { broken, plugins: false }), { started: [`${second} on migrated by ${second}`], error: 'synthetic' }, 'there is nothing to leave out')
  // What "Download Again" does once there is a better one.
  setCurrent(home.paths, home.add('2.1.1'))
  assert.deepEqual(await boot(home, { broken }), { started: [`2.1.1 on migrated by ${second}`], withoutPlugins: false })
})

test('a start long after an update is not repeated, and a kernel that is downloaded again counts as an update', async (t) => {
  const { home, second } = await updated(t)
  await boot(home)
  const options = { broken: { [second]: 'with plugins' } }
  assert.deepEqual(await boot(home, options), { started: [`${second} on migrated by ${second}`], error: 'synthetic' })
  setCurrent(home.paths, second)
  assert.equal((await boot(home, options)).withoutPlugins, true)
})

test('quitting during a start is no failure', async (t) => {
  for (const broken of [{}, { '2.1.0': 'always' }]) {
    const { home, second } = await updated(t)
    let quitting = false
    const { started, error } = await boot(home, { broken, onStart: () => { quitting = true }, isQuitting: () => quitting })
    assert.equal(started.length, 1)
    assert.ok(error)
    assert.equal(home.state().ready, false)
    assert.equal((await boot(home)).started[0], `${second} on migrated by ${second}`)
  }
})

test('a full disk keeps no kernel from its own data, and an update waits for space', async (t) => {
  const { home, first, second } = await updated(t)
  // Nothing can be written there, as on a full disk.
  const blocked = `${home.paths.currentFile}.tmp`
  mkdirSync(blocked)
  assert.match((await boot(home)).error, /current\.json\.tmp/)
  assert.equal(home.read(), `migrated by ${first}`, 'the update has not touched the data')
  rmSync(blocked, { recursive: true })
  await boot(home)
  mkdirSync(blocked)
  assert.deepEqual(await boot(home), { started: [`${second} on migrated by ${second}`], withoutPlugins: false })
})

test('a page that never answers is asked again', async () => {
  const page = (answer) => ({ webContents: { executeJavaScript: answer } })
  assert.equal(await askPage(page(() => new Promise(() => {})), '', 20), undefined)
  assert.equal(await askPage(page(() => Promise.reject(new Error('synthetic'))), ''), undefined)
  assert.equal(await askPage(page(async () => 'yes'), ''), 'yes')
})

test('a checked kernel stays when it is newer than the one that runs, and takes the place of a damaged one', async (t) => {
  const { paths, add } = setUp(t)
  const [old, id, failed] = [add('1.9.0'), add('2.0.0'), add('2.0.1')]
  setFailed(paths, BUILD, failed, 'unfit')
  setCurrent(paths, old)
  await cleanUp(paths, findRuntime(paths, old), BUILD)
  assert.deepEqual(readdirSync(paths.runtimes).sort(), [old, id, 'current.json', 'failed.json'].sort())
  const folder = join(paths.runtimes, `${PARTIAL}new`)
  putKernel(folder, id)
  write(join(folder, 'new'), '')
  publish(paths, folder, id)
  assert.ok(existsSync(join(paths.runtimes, id, 'new')))
  setCurrent(paths, old)
  await cleanUp(paths, findRuntime(paths, old), BUILD)
  assert.deepEqual(readdirSync(paths.runtimes).sort(), [old, 'current.json', 'failed.json'].sort(), 'the new one has no mark yet')
})

const DUMP = `- id: ui-cua
  name: '@deepseek-ai/dsh-cua'
  disabled: true
- id: cua-runtime
  name: '@deepseek-ai/dsh-cua/runtime-group'
  config:
    - id: cua-macos
      name: '@deepseek-ai/dsh-cua-macos'
  disabled: true
- id: fishball-computer-use-off
  name: file:///app/src/computer-use-off.mjs
- id: tools
  name: '@deepseek-ai/dsh-tools'
`
test('a kernel fails its check unless computer use is provably off', () => {
  const problems = (dump, stderr = '') => composeProblems(dump, stderr).join()
  assert.equal(problems(DUMP, 'entry "dsh-instance" not found'), '')
  assert.match(problems(DUMP.replace('id: cua-runtime', 'id: desktop-control'), 'entry "cua-runtime" not found'), /no row cua-runtime.*not off: cua-runtime.*another row: desktop-control|no row cua-runtime.*not off: cua-runtime/)
  assert.match(problems(DUMP.replace('  disabled: true\n', '')), /not off: ui-cua/)
  assert.match(problems(DUMP + "- id: helper\n  name: '@deepseek-ai/dsh-computer-use'\n"), /another row: helper/)
  assert.match(problems(DUMP + "- id: group\n  config:\n    - id: x\n      name: '@deepseek-ai/dsh-cua-macos'\n"), /another row: group/)
  assert.match(problems(DUMP.replace('fishball-computer-use-off', 'x')), /not withdrawn/)
  assert.match(problems(DUMP, 'entry "llm-deepseek" not found'), /no row llm-deepseek/, 'a renamed DeepSeek row')

  const row = (name, more) => ({ id: name, name, disabled: false, active: true, ...more })
  const running = (rows, tools = []) => runningProblems({ rows: [row('fishball-generic'), row(`${CORE}/main`), ...rows], tools }, ['fishball-generic', CORE]).join()
  assert.equal(running([row('@deepseek-ai/dsh-cua', { disabled: true, active: false })], ['run_code']), '')
  assert.match(running([row('@deepseek-ai/dsh-cua-macos')]), /is running/)
  assert.match(running([], ['cua_run_code']), /tool: cua_run_code/)
  assert.match(running([row(`${CORE}/session-route`, { active: false })]), /did not load/)
  assert.match(runningProblems({ rows: [], tools: [] }, [CORE]).join(), /is not running/)

  assert.match(problems(DUMP, `dsh: skipping profile bundle "${CORE}": it is incompatible`), /leaves out fishball-core/)
  const off = { disabled: true, active: false }
  const dump = "- id: board\n  name: board\n- id: windows\n  name: windows\n  disabled: !!js process.platform !== 'win32'\n- id: old\n  name: old\n  disabled: true\n"
  assert.deepEqual(runningProblems({ rows: ['windows', 'old'].map((name) => row(name, off)), tools: [] }, [], dump), [])
  assert.deepEqual(runningProblems({ rows: [row('board', off)], tools: [] }, [], dump), ['DSH switched off board'])
})

test('the proxy of the system is used, unless the user has set one', () => {
  const proxy = (answer, env = {}) => systemProxy(answer, env).HTTPS_PROXY
  assert.equal(proxy('PROXY 10.0.0.1:8080; DIRECT'), 'http://10.0.0.1:8080')
  assert.equal(proxy('HTTPS proxy.test:443'), 'https://proxy.test:443')
  assert.equal(proxy('SOCKS5 10.0.0.1:1080;PROXY 10.0.0.1:8080'), 'http://10.0.0.1:8080')
  for (const answer of ['DIRECT', 'DIRECT; PROXY 10.0.0.1:8080', 'SOCKS5 10.0.0.1:1080', '', 'PROXY']) assert.deepEqual(systemProxy(answer, {}), {}, answer)
  assert.equal(proxy('PROXY 10.0.0.1:8080', { https_proxy: 'http://own.test' }), undefined)
})

test('the app looks for updates again every day, through the proxy of the system', async (t) => {
  const { home, paths } = setUp(t)
  const looks = join(home, 'looks')
  const appFolder = join(home, 'shell')
  write(join(appFolder, 'src/update-worker.mjs'), `import { appendFileSync } from 'node:fs'
appendFileSync(${JSON.stringify(looks)}, process.env.HTTPS_PROXY + '\\n')
process.send({ kind: 'current' }, () => process.exit(0))`)
  const kept = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^https?_proxy$/i.test(name)))
  for (const name of Object.keys(kept)) delete process.env[name]
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() })
  t.after(() => { mock.timers.reset(); Object.assign(process.env, kept) })
  mkdirSync(paths.root, { recursive: true })
  const updates = createUpdates({
    electron: { app: { getLocale: () => 'en' }, session: { defaultSession: { resolveProxy: async () => 'PROXY 10.0.0.1:8080' } } },
    paths, appFolder, build: BUILD, getWindow: () => undefined,
  })
  await updates.begin({ id: '2.0.0', dsh: '0.4.0' }, undefined, Promise.resolve())
  const count = () => (existsSync(looks) ? readFileSync(looks, 'utf8').split('\n').length - 1 : 0)
  // Timers are mocked, so this waits by looking: for the search, and then for its process to be gone.
  const until = async (expected) => {
    while (count() < expected || process.getActiveResourcesInfo().includes('ProcessWrap')) await turn()
    for (let i = 0; i < 2_000; i++) await turn()
  }
  mock.timers.tick(5_000)
  await until(1)
  const HOUR = 3_600_000
  for (let hour = 0; hour < 23; hour++) mock.timers.tick(HOUR)
  await until(1)
  assert.equal(count(), 1, 'not before a day has passed')
  mock.timers.tick(HOUR)
  await until(2)
  assert.equal(readFileSync(looks, 'utf8'), 'http://10.0.0.1:8080\n'.repeat(2))
  await updates.stop()
  for (let hour = 0; hour < 30; hour++) mock.timers.tick(HOUR)
  await until(2)
  assert.equal(count(), 2)
})

test('every result has a text in both languages', () => {
  const kinds = ['current', 'staging', 'staged', 'shell', 'unfit', 'package', 'space', 'folder', 'error']
  for (const language of ['en-US', 'zh-CN']) for (const kind of kinds) assert.ok(statusText(textsFor(language), { kind, version: '2.0.0' }).length > 5)
  assert.equal(statusText(textsFor('en'), { kind: 'unfit' }), 'New Fishball version requires a newer Fishball Desktop app')
  for (const language of ['en-US', 'zh-CN']) for (const kind of ['none', 'unread', 'stagedBack']) assert.ok(statusText(textsFor(language), { kind, version: '2.0.0', time: 0 }).length >= 5)
  assert.equal(statusText(textsFor('zh'), { kind: 'unfit', version: '2.0.0-staging.1.aaaaaaa_2.0.0-staging.1.bbbbbbb' }), '测试版检查失败', 'the app is not to blame')
  assert.match(statusText(textsFor('zh-Hans'), { kind: 'staged', version: '2.0.0' }), /准备好/)
  assert.equal(textsFor('fr'), textsFor('en'))
})

test('the download page says what is going on, and what can be done', () => {
  const show = (status, options) => { const { title, detail, value, buttons } = pageFor(status, { language: 'zh-Hans-CN', ...options }); return [title, detail, value, buttons.map(({ action }) => action).join(' ')] }
  assert.deepEqual(show({ kind: 'preparing' }), ['正在下载 Fishball', '正在查找最新版本…', 0, 'quit'])
  assert.deepEqual(show({ kind: 'downloading', done: 98e6, total: 198e6, value: 0.5 }), ['正在下载 Fishball', '98 / 198 MB', 0.5, 'quit'])
  assert.deepEqual(show({ kind: 'checking', version: '1.5.0', value: 1 }), ['正在安装和检查', 'Fishball 1.5.0', 1, ''])
  assert.deepEqual(show({ kind: 'offline', value: 0.5 }), ['网络中断', '第一次打开要联网下载，连上后会自动继续', 0.5, 'retry'])
  assert.deepEqual(show({ kind: 'error', value: 0.5 }), ['下载暂停', '暂时无法连接 npm', 0.5, 'retry'])
  assert.deepEqual(show({ kind: 'space', needed: 1.4e9, free: 0.64e9 }), ['磁盘剩余空间不足', '需要 1.4 GB，现在只剩 0.6 GB', undefined, 'retry'])
  assert.deepEqual(show({ kind: 'folder', folder: '/x' }), ['数据文件夹用不了', '没法写入 /x，请检查它的权限再试', undefined, 'retry'])
  assert.equal(show({ kind: 'space' })[1], '请腾出一些空间再试', 'it became full on the way')
  for (const kind of ['unfit', 'package']) assert.deepEqual(show({ kind, version: '1.5.0' }), ['当前版本错误', 'Fishball 1.5.0 没通过检查', undefined, 'log retry'])
  assert.deepEqual(show({ kind: 'shell' }).at(-1), 'quit app')
  // While test versions are on, there is always the way back to the release.
  for (const kind of ['error', 'offline', 'none', 'unfit', 'space', 'folder']) assert.match(show({ kind, test: true, version: '1.5.0' }).at(-1), /release/, kind)
  assert.equal(show({ kind: 'error', test: true })[1], '暂时无法连接 GitHub')
  assert.equal(show({ kind: 'shell', test: true }).at(-1), 'release quit app')
  // Downloaded once more, while there is one that works.
  for (const kind of ['downloading', 'offline', 'error', 'space', 'folder', 'unfit', 'shell']) assert.match(show({ kind, version: '1.5.0', done: 0, total: 1 }, { canKeep: true }).at(-1), /^keep/, kind)
  assert.equal(pageFor({ kind: 'preparing' }, { language: 'fr' }).title, 'Downloading Fishball')
  assert.deepEqual(show({ kind: 'done' }, { canKeep: true }), ['下载好了', '', 1, ''])
})

test('the eye of the mark says it too', () => {
  const eyes = { preparing: 'look', downloading: 'look', checking: 'look', error: 'open', offline: 'x', space: 'x', folder: 'x', unfit: 'x', package: 'x', shell: 'x', done: 'smile' }
  for (const [kind, eye] of Object.entries(eyes)) assert.equal(pageFor({ kind, done: 0, total: 1, version: '1.5.0' }, { language: 'en' }).eye, eye, kind)
})
