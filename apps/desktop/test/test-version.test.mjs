/** What becomes of the user's data when the app goes to a test version and back. No Electron, no network: a start writes only its name into the data. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { appPaths } from '../src/paths.mjs'
import { dataRuntime, setCurrent, useKernel, writeJson } from '../src/runtimes.mjs'
import { dataFor, dataOfTest, forgetWayBack, prepareData, setWantsTest, wantsTest } from '../src/test-version.mjs'
import { goTogether, isTest, nameOf, selectPairs } from '../src/versions.mjs'

const both = (version) => `${version}_${version}`
const test15 = both('1.5.0-staging.20270101000000.aaaaaaa')
const test16 = both('1.6.0-staging.20270102000000.bbbbbbb')
const later16 = both('1.6.0-staging.20270103000000.ccccccc')
const test17 = both('1.7.0-staging.20270201000000.ddddddd')
const release = both

function setUp(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-data-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const paths = appPaths({ HOME: home })
  const file = join(paths.dshHome, 'sessions/one')
  mkdirSync(join(paths.dshHome, 'sessions'), { recursive: true })
  writeFileSync(file, '')
  const read = () => readFileSync(file, 'utf8')
  return {
    paths, file, read,
    copies: () => (existsSync(paths.copies) ? readdirSync(paths.copies).map((name) => name.split('-')[0]).sort() : []),
    /** As boot.mjs and main.mjs do it. `name`: what the user does meanwhile. @returns what was there */
    async start(id, name) {
      assert.ok(dataFor(paths, id), `${id} can start`)
      setCurrent(paths, id)
      await prepareData(paths, id)
      const found = read()
      useKernel(paths, { id })
      await forgetWayBack(paths, id)
      writeFileSync(file, `${found} ${name}`)
      return found.trim()
    },
  }
}

test('a test version is known by its name, and no range or release takes it for a release', () => {
  assert.deepEqual([test16, release('1.6.0'), '1.6.0-staging.1.aaaaaaa_1.6.0', '1.6.0-rc.1', undefined].map(isTest), [true, false, false, false, false])
  assert.equal(nameOf(test16, true), '1.6.0 测试版 bbbbbbb（内核 bbbbbbb）')
  const core = { version: '1.6.0-staging.1.aaaaaaa', engines: { dsh: '^0.4.0', 'fishball-desktop-kernel': '>=1.6.0' } }
  const kernel = { version: '1.6.0-staging.1.bbbbbbb', engines: { 'fishball-core': '^1.6.0', 'fishball-desktop': '1', node: '*' }, dependencies: { '@deepseek-ai/dsh': '0.4.0' } }
  assert.ok(goTogether(core, kernel, '24.24.0'), 'semver alone puts a prerelease below its release')
  assert.equal(goTogether({ ...core, version: '1.5.0-staging.1.aaaaaaa' }, kernel, '24.24.0'), false)
  const on = (manifest, latest) => ({ 'dist-tags': { latest }, versions: { [latest]: { ...manifest, version: latest }, [manifest.version]: manifest } })
  assert.deepEqual(selectPairs(on(kernel, '1.6.0'), on(core, '1.6.0'), '24.24.0').usable, [release('1.6.0')], 'not even if one were on npm')
})

test('back to the release from before: its data is as it was, and the test version’s is kept for the next time', async (t) => {
  const { paths, start, copies } = setUp(t)
  await start(release('1.5.0'), 'A')
  assert.equal(await start(test16, 'B'), 'A')
  assert.deepEqual(copies(), ['before'])
  assert.equal(await start(later16, 'C'), 'A B', 'another build goes on with the data')
  assert.deepEqual(copies(), ['before'], 'and makes no other copy')
  assert.equal(dataFor(paths, release('1.5.0')).kind, 'copy')
  assert.equal(await start(release('1.5.0'), 'D'), 'A')
  assert.deepEqual(copies(), ['test'])
  assert.equal(dataOfTest(paths).id, later16)

  setWantsTest(paths, true, { restore: true })
  assert.equal(await start(later16, 'E'), 'A B C')
  assert.deepEqual(copies(), ['before'])
  assert.equal(await start(release('1.5.0'), 'F'), 'A D')

  setWantsTest(paths, true)
  assert.equal(await start(later16, 'G'), 'A D F', 'or with what the release has')
  assert.deepEqual(copies(), ['before', 'test'], 'and nothing is thrown away')
  assert.equal(wantsTest(paths), true)
})

test('once the release is out that the test version became, all data goes on', async (t) => {
  const { paths, start, copies } = setUp(t)
  await start(release('1.5.0'), 'A')
  await start(test16, 'B')
  assert.equal(dataFor(paths, release('1.5.1')).kind, 'copy', 'a release of a lower number cannot read it')
  assert.equal(dataFor(paths, release('1.6.0')).kind, 'current')
  assert.equal(await start(release('1.6.0'), 'C'), 'A B')
  assert.deepEqual(copies(), [])
})

test('where nobody has raised the number yet, the release of the same number is still the older one', async (t) => {
  const { start } = setUp(t)
  await start(release('1.5.0'), 'A')
  await start(test15, 'B')
  assert.equal(await start(release('1.5.0'), 'C'), 'A')
})

test('a test version with a higher number keeps a way back to a release in between', async (t) => {
  const { paths, start, copies } = setUp(t)
  await start(release('1.5.0'), 'A')
  await start(test16, 'B')
  assert.equal(await start(test17, 'C'), 'A B')
  assert.deepEqual(copies(), ['before', 'before'])
  assert.equal(dataFor(paths, test16), undefined, 'no older test version gets the data')
  assert.equal(await start(release('1.6.0'), 'D'), 'A B')
  assert.deepEqual(copies(), ['test'])
})

test('without a copy an older release gets nothing', async (t) => {
  const { paths, start } = setUp(t)
  await start(release('1.5.0'), 'A')
  await start(test16, 'B')
  rmSync(paths.copies, { recursive: true })
  assert.equal(dataFor(paths, release('1.4.0')), undefined)
  await assert.rejects(prepareData(paths, release('1.4.0')), /cannot read/)
})

test('a way back that is cut short anywhere is finished by the next start', async (t) => {
  for (const done of [0, 1, 2, 3]) {
    const { paths, start, read, copies } = setUp(t)
    await start(release('1.5.0'), 'A')
    await start(test16, 'B')
    const [name] = readdirSync(paths.copies)
    const out = { name: 'test-1', kind: 'test', id: test16, time: 1 }
    writeJson(join(paths.copies, 'moving.json'), { out, in: { name, id: release('1.5.0') } })
    if (done > 0) { mkdirSync(join(paths.copies, 'test-1')); writeJson(join(paths.copies, 'test-1/copy.json'), { kind: 'test', id: test16, time: 1 }) }
    if (done > 1) renameSync(paths.dshHome, join(paths.copies, 'test-1/dsh'))
    if (done > 2) renameSync(join(paths.copies, name, 'dsh'), paths.dshHome)
    await prepareData(paths, release('1.5.0'))
    assert.equal(read().trim(), 'A', `after step ${done}`)
    assert.equal(dataRuntime(paths), release('1.5.0'))
    assert.deepEqual(copies(), ['test'])
    assert.equal(readFileSync(join(paths.copies, 'test-1/dsh/sessions/one'), 'utf8').trim(), 'A B')
  }
})

test('a copy has the same times, rights and links', { skip: process.platform === 'win32' }, async (t) => {
  const { paths, file, start } = setUp(t)
  await start(release('1.5.0'), 'A')
  writeFileSync(join(paths.dshHome, 'secret'), 'x', { mode: 0o600 })
  symlinkSync('sessions/one', join(paths.dshHome, 'link'))
  symlinkSync('/nowhere', join(paths.dshHome, 'dead'))
  utimesSync(file, 1_000, 2_000)
  await prepareData(paths, test16)
  const copy = join(paths.copies, readdirSync(paths.copies)[0], 'dsh')
  assert.equal(statSync(join(copy, 'sessions/one')).mtimeMs, 2_000_000)
  assert.equal(statSync(join(copy, 'secret')).mode & 0o777, 0o600)
  assert.deepEqual(['link', 'dead'].map((name) => readlinkSync(join(copy, name))), ['sessions/one', '/nowhere'])
})
