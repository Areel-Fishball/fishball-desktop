/** The test build of the kernel: what it takes from the other repositories' test releases, and what it goes with. Their GitHub is a server on this machine. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { CORE, DSH, goTogether } from '../../apps/desktop/src/versions.mjs'
import { CONNECTOR } from '../lib/connector.mjs'
import { ROOT } from '../lib/dsh.mjs'
import { integrityOf } from '../lib/packages.mjs'
import { fetchTest, pinPackages, takeInstallers, testManifest } from '../pack-staging.mjs'
import { RELEASE } from '../staging-release.mjs'

const REPOSITORY = 'dsh-fishball'
const FILE = 'fishball-core-staging.tgz'
const DATA = Buffer.from([0, 255, 128])
const HASH = '1a2b3c4'.padEnd(40, 'e')
const TEST_CORE = '1.6.0-staging.20270102093000.1a2b3c4-5d6e7f8'

/** GitHub with one test release; `list` changes what its list says, and `served` is the file, if it is there. */
async function github(t, { list = {}, served = DATA } = {}) {
  const content = {
    [RELEASE.list]: JSON.stringify({ format: RELEASE.format, version: TEST_CORE, commits: { [REPOSITORY]: HASH }, files: { [CORE]: { file: FILE, version: TEST_CORE, integrity: integrityOf(DATA), size: DATA.length } }, ...list }),
    [FILE]: served,
  }
  const server = createServer(({ url }, response) => {
    const found = content[url.replace(`/${REPOSITORY}/releases/download/staging-build/`, '')]
    response.writeHead(found ? 200 : 404).end(found)
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => { server.close(); server.closeAllConnections() })
  return `http://127.0.0.1:${server.address().port}`
}

test('a package of a test release comes with its version and its commit', async (t) => {
  assert.deepEqual(await fetchTest(await github(t), REPOSITORY, CORE), { data: DATA, version: TEST_CORE, commit: HASH })
})

test('a file that is not the one in the list, a list of another format and a missing one are refused, each by name', async (t) => {
  for (const [release, says] of [
    [{ served: Buffer.from('another') }, [FILE]],
    [{ list: { format: 2 } }, [REPOSITORY, 'format', '2']],
    [{ served: null }, ['404', FILE]],
  ]) {
    await assert.rejects(fetchTest(await github(t, release), REPOSITORY, CORE), ({ message }) => says.every((part) => message.includes(part)) || assert.fail(message))
  }
  await assert.rejects(fetchTest(await github(t), 'no-repository', CORE), /404.*no-repository/)
})

test('both packages are raised, and only what the lockfile has of them is dropped', () => {
  const dependencies = { [CORE]: '1.5.0', [CONNECTOR]: '1.5.1', semver: '7.8.6' }
  const manifest = { name: 'app', dependencies: { ...dependencies } }
  const kept = ['node_modules/semver', `node_modules/${CORE}-x`, `node_modules/${CONNECTOR}-x/node_modules/zod`]
  const dropped = [CORE, CONNECTOR].flatMap((name) => [`node_modules/${name}`, `node_modules/${name}/node_modules/zod`])
  const lock = { packages: { '': { dependencies: { ...dependencies } }, ...Object.fromEntries([...kept, ...dropped].map((path) => [path, { version: '1.0.0' }])) } }
  pinPackages(manifest, lock, '1.6.0')
  const raised = { ...dependencies, [CORE]: '1.6.0', [CONNECTOR]: '1.6.0' }
  assert.deepEqual(manifest, { name: 'app', dependencies: raised })
  assert.deepEqual(lock.packages[''].dependencies, raised)
  assert.deepEqual(Object.keys(lock.packages).sort(), ['', ...kept].sort())
})

test('a test kernel goes with test cores of its number and the releases after them, by the app\'s own rule', () => {
  const engines = { node: '^24.22.3', 'fishball-desktop': '1' }
  const version = '1.5.0-staging.20270102093000.1a2b3c4-5d6e7f8'
  const kernel = testManifest({ name: 'kernel', version: '1.5.0', engines: { ...engines, [CORE]: '^1.5.0' }, dependencies: { [DSH]: '0.4.0-rc.2' } }, version, '1.6.0')
  assert.equal(kernel.version, version)
  assert.deepEqual(kernel.engines, { ...engines, [CORE]: '>=1.6.0-staging.0 <2.0.0-0' })
  const goes = (core) => goTogether({ version: core, engines: { dsh: '>=0.4.0-rc.1 <0.4.1-0' } }, kernel, '24.22.3')
  assert.deepEqual([TEST_CORE, '1.6.0', '1.7.2', '1.5.9', '2.0.0-rc.1', '2.0.0'].filter(goes), [TEST_CORE, '1.6.0', '1.7.2'])
})

test('the installers of this app version get names that never change, and one that is missing stops it', (t) => {
  const from = mkdtempSync(join(tmpdir(), 'fishball-installers-'))
  t.after(() => rmSync(from, { recursive: true, force: true }))
  const out = join(from, 'out')
  mkdirSync(out)
  const version = '1.6.0-staging.20270102093000.1a2b3c4'
  for (const name of [`${version}-amd64.deb`, `${version}-test-setup.exe`, '1.6.0-amd64.deb']) writeFileSync(join(from, `Fishball-Desktop-${name}`), name)
  const files = { 'fishball-desktop-linux': 'fishball-desktop-staging-amd64.deb', 'fishball-desktop-windows': 'fishball-desktop-staging-setup.exe' }
  assert.deepEqual(takeInstallers(from, out, version), files)
  assert.deepEqual(readdirSync(out).sort(), Object.values(files).sort())
  assert.equal(readFileSync(join(out, files['fishball-desktop-linux']), 'utf8'), `${version}-amd64.deb`)
  assert.throws(() => takeInstallers(from, out, '1.6.1'), /ENOENT/)
})

test('the workflow runs for staging only, and only the job that installs nothing can write', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/staging.yml'), 'utf8').replace(/(^| )#.*$/gm, '')
  const [head, jobs] = workflow.split(/^jobs:\n/m)
  // A run by hand may name any branch, so the first job itself has to refuse the others.
  assert.match(head, /^on:\n {2}push:\n {4}branches: \[staging\]\n {2}workflow_dispatch: *\n(?! )/m)
  assert.match(head, /^permissions: \{\}$/m)
  const [, pack, release, ...more] = jobs.split(/^ {2}\w+:\n/m)
  assert.equal(more.length, 0)
  assert.match(pack, /^ {4}if: github\.ref == 'refs\/heads\/staging'$/m)
  assert.match(release, /^ {4}needs: pack$/m)
  const permissions = (job) => [...job.matchAll(/^ *permissions:(.*\n(?: {6}\S.*\n)*)/gm)].map((match) => match[1].trim())
  assert.deepEqual([pack, release].map(permissions), [['contents: read'], ['contents: write']])
  assert.match(release, /actions\/download-artifact@/)
  assert.doesNotMatch(release, /npm|npx|yarn|setup-node/)
  assert.doesNotMatch(workflow, /npm publish|id-token|secrets/)
})
