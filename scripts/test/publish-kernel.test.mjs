/** What decides whether a kernel is published, and the publish itself. npm is played by a server on this machine, and by an `npm` that hands its arguments to it. */
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { CORE, KERNEL } from '../../apps/desktop/src/versions.mjs'
import { CONNECTOR } from '../lib/connector.mjs'
import { ROOT } from '../lib/dsh.mjs'
import { packKernel } from '../lib/kernel.mjs'
import { distTag } from '../publish-kernel.mjs'

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-publish-')))
after(() => rmSync(temp, { recursive: true, force: true }))
const scratch = () => mkdtempSync(join(temp, 'case-'))

const readJson = (file) => JSON.parse(readFileSync(join(ROOT, file), 'utf8'))
const VERSION = readJson('versions.json').kernel
const { dependencies, repository } = readJson('package.json')
/** What the kernel needs on npm, as `<name>@<version>`. */
const [connector, core] = [CONNECTOR, CORE].map((name) => `${name}@${dependencies[name]}`)

const TAGS_URL = `/-/package/${KERNEL}/dist-tags`
/** The numbers of this version, and those with more in one of them. */
const NUMBERS = VERSION.split(/[.-]/).slice(0, 3).map(Number)
const ahead = (index) => NUMBERS.map((number, at) => (at === index ? number + 1 : at > index ? 0 : number)).join('.')
/** What state and publish say of a version that would move npm's `latest` back. */
const OLDER = ['is older than', 'raise the version']

const digest = (bytes) => `sha512-${createHash('sha512').update(bytes).digest('base64')}`
/** Writes files, given as { path: content }, all with one time; an undefined content writes none. */
function put(folder, files, time = new Date()) {
  for (const [path, content] of Object.entries(files)) {
    if (content === undefined) continue
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), content)
    utimesSync(join(folder, path), time, time)
  }
}

const FILES = {
  LICENSE: 'MIT', 'kernel/repair.mjs': 'export default 1', 'node_modules/a/index.js': '1', 'node_modules/a/README.md': 'one',
  'node_modules/a/package.json': '{}',
}
/** A package as `npm pack` makes it. Files of another time give other bytes. */
function pack({ manifest, files, time } = {}) {
  const folder = scratch()
  put(join(folder, 'package'), { 'package.json': JSON.stringify({ name: KERNEL, version: VERSION, repository, ...manifest }), ...FILES, ...files }, time)
  const file = join(folder, `${KERNEL}-${VERSION}.tgz`)
  execFileSync('tar', ['-czf', file, '-C', folder, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  return file
}

/** An npm that has these packages, given as `<name>@<version>`, and `kernel`, a file, as this version of the kernel, with these dist-tags. `answers` gives a package, or an address, another status. */
async function fakeNpm(t, { has = [], kernel, tags, answers = {} } = {}) {
  const calls = []
  let bytes = kernel && readFileSync(kernel)
  const server = createServer(async (request, response) => {
    const answer = (status, body = '{}') => response.writeHead(status).end(body)
    if (request.method === 'POST') {
      calls.push(JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString()))
      const file = calls.at(-1)[1]
      // Not visible at once, as on npm.
      setTimeout(() => { bytes = readFileSync(file) }, 100).unref()
      return answer(200)
    }
    const [name, version] = request.url.slice(1).split('/')
    const id = `${name}@${version}`
    const status = answers[id] ?? answers[request.url]
    if (status) return answer(status)
    if (request.url === TAGS_URL && tags) return answer(200, JSON.stringify(tags))
    if (request.url === '/kernel.tgz') return answer(200, bytes)
    if (id === `${KERNEL}@${VERSION}` && bytes) return answer(200, JSON.stringify({ name, version, dist: { integrity: digest(bytes), tarball: `${url}/kernel.tgz` } }))
    return has.includes(id) ? answer(200, JSON.stringify({ name, version, dist: { integrity: digest(id) } })) : answer(404)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const url = `http://127.0.0.1:${server.address().port}`
  const bin = scratch()
  writeFileSync(join(bin, 'npm'), `#!/usr/bin/env node\nfetch('${url}', { method: 'POST', body: JSON.stringify(process.argv.slice(2)) }).then(({ ok }) => process.exit(ok ? 0 : 1))\n`, { mode: 0o755 })
  const PATH = [bin, dirname(process.execPath), process.env.PATH].join(delimiter)
  const run = (args, { cwd = ROOT, output } = {}) => new Promise((resolve) => {
    const env = { ...process.env, PATH, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: undefined, RELEASE_REGISTRY: url, RELEASE_WAIT_MS: '5000', RELEASE_POLL_MS: '20' }
    execFile(process.execPath, [join(ROOT, 'scripts/publish-kernel.mjs'), ...args], { cwd, env, timeout: 30_000 }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }))
  })
  return { url, calls, run }
}

/** Stopped, with all of `expected` on stderr. */
function assertStopped({ code, stdout, stderr }, expected = []) {
  assert.equal(code, 1, stderr + stdout)
  for (const text of ['STOP:', ...expected]) assert.ok(stderr.includes(text), `${text} is missing in: ${stderr}`)
}

/** Runs `state` with a GITHUB_OUTPUT that has a line already, and gives what it adds, too. */
async function state(npm) {
  const output = join(scratch(), 'output')
  writeFileSync(output, 'before=1\n')
  const result = await npm.run(['state'], { output })
  const [first, ...written] = readFileSync(output, 'utf8').trimEnd().split('\n')
  assert.equal(first, 'before=1')
  return { ...result, written: Object.fromEntries(written.map((line) => line.split('='))) }
}

for (const [name, has, isLive, waits] of [
  ['all that it needs is on npm', [connector, core], false, []],
  ['the core is not', [connector], false, [core]],
  ['the connector is there in another version only', [`${CONNECTOR}@0.0.1`, core], false, [connector]],
  ['neither is', [], false, [connector, core]],
  ['the kernel is there as well', [connector, core], true, []],
]) {
  test(`the state says what the kernel waits for: ${name}`, async (t) => {
    const { code, stdout, stderr, written } = await state(await fakeNpm(t, { has, kernel: isLive ? pack() : undefined }))
    assert.equal(code, 0, stderr)
    assert.ok(stdout.includes(isLive ? 'already on npm' : 'not on npm yet'), stdout)
    assert.deepEqual({ ...written, waits: written.waits?.split(' ').filter(Boolean).sort() }, { version: VERSION, publish: String(!isLive), waits })
    for (const id of waits) assert.ok(stdout.includes(id.split('@')[0]), stdout)
  })
}

test('the state is not guessed when npm fails for a package that the kernel needs', async (t) => {
  for (const id of [connector, core]) {
    const result = await state(await fakeNpm(t, { has: [connector, core], answers: { [id]: 500 } }))
    assertStopped(result)
    assert.deepEqual(result.written, {})
  }
})

test('the state stops at a kernel that is older than the latest one on npm', async (t) => {
  const result = await state(await fakeNpm(t, { has: [connector, core], tags: { latest: ahead(2) } }))
  assertStopped(result, OLDER)
  assert.deepEqual(result.written, {})
})

const ONLY_TEXT = 'Only text differs'
/** Runs `compare` with a kernel of the files `before` on npm, and one of `after`. */
async function compareFiles(t, before, after) {
  const npm = await fakeNpm(t, { kernel: pack({ ...before, time: new Date('2026-01-01') }) })
  const result = await npm.run(['compare', pack(after)])
  assert.deepEqual(npm.calls, [])
  return result
}
/** `code`, and none of the text, is on stderr with a STOP, or else `text` is in the note on stdout; with neither there is no note. */
function assertCompared(result, { code = [], text = [] }) {
  if (code.length) assertStopped(result, ['raise the version', ...code])
  else assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(text.filter((file) => result.stderr.includes(file)), [], result.stderr)
  const note = !code.length && text.length > 0
  assert.equal(result.stdout.includes(ONLY_TEXT), note, result.stdout)
  if (note) assert.deepEqual(text.filter((file) => !result.stdout.includes(file)), [], result.stdout)
}

for (const [name, files, differ, manifest] of [
  ['the same files of another time are the same', {}, {}],
  ['a changed README.md in node_modules is text', { 'node_modules/a/README.md': 'two' }, { text: ['node_modules/a/README.md'] }],
  ['code in node_modules counts', { 'node_modules/a/index.js': undefined, 'node_modules/a/new.js': '', 'node_modules/a/README.md': 'two' },
    { code: ['node_modules/a/index.js', 'node_modules/a/new.js'], text: ['node_modules/a/README.md'] }],
  ['a description in the manifest is text', {}, { text: ['package.json'] }, { description: 'new' }],
  ['a dependency in the manifest is code', {}, { code: ['package.json'] }, { dependencies: { a: '1' } }],
  ['manifests that are new or gone are code', { 'node_modules/a/package.json': undefined, 'node_modules/b/package.json': '{}' },
    { code: ['node_modules/a/package.json', 'node_modules/b/package.json'] }],
]) {
  test(`compared with npm, ${name}`, async (t) => assertCompared(await compareFiles(t, {}, { files, manifest }), differ))
}

const TEXT_FILES = ['README.md', 'README.zh-CN.md', 'README.a.b.txt', 'LICENSE', 'LICENCE', 'LICENSE.md', 'LICENCE.txt', 'LICENSE.MIT.txt', 'LICENSES.txt',
  'LICENSES.md', 'THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.txt', 'docs/README.md', 'lib/deep/LICENSE']
const CODE_FILES = ['SKILL.md', 'docs.md', 'docs/guide.txt', 'README', 'LICENSES', 'THIRD_PARTY_NOTICES', 'LICENSE.js', 'LICENSE.md.js', 'README.mdx', 'READMES.md',
  'README-old.md', 'OLD_README.md', 'NOTICES.md', 'readme-loader.js', 'notices.js', 'folder/README.md/index.js', 'folder/LICENSE/index.js']
// Each in a folder of its own, so that no path is a part of another one.
const at = (file, index) => `node_modules/f${index}/${file}`
const filled = (files, content) => ({ files: Object.fromEntries(files.map((file) => [file, content])) })
for (const [name, before, after] of [['changed', '1', '2'], ['new', undefined, '1'], ['gone', '1', undefined]]) {
  test(`compared with npm, files that are ${name} are text or code by their names`, async (t) => {
    for (const [kind, files] of Object.entries({ text: TEXT_FILES.map(at), code: CODE_FILES.map(at) })) {
      assertCompared(await compareFiles(t, filled(files, before), filled(files, after)), { [kind]: files })
    }
  })
}

// Manifests that are on both sides, as [what changes, [before, after]]. What is in one field only is changed, new and gone.
const inField = (field, one = { a: '1' }, two = { a: '2' }) => Object.entries({ changed: [one, two], new: [undefined, one], gone: [one, undefined] })
  .map(([how, sides]) => [`${field} ${how}`, sides.map((value) => ({ [field]: value }))])
const MANIFESTS = Object.freeze({
  text: [
    ...['//', '//build', 'description', 'keywords', 'author', 'contributors', 'license', 'repository', 'homepage', 'bugs', 'funding',
      'devDependencies', 'workspaces', 'scripts'].flatMap((field) => inField(field)),
    ['a script beside install', [{ scripts: { install: '1', test: '1' } }, { scripts: { install: '1', test: '2' } }]],
    ['scripts like install', [{ scripts: { prepare: '1' } }, { scripts: { prepare: '2', 'postinstall:web': '1' } }]],
    ['the order', [{ main: '1', type: '1' }, { type: '1', main: '1' }]],
    ['the order and text', [{ main: '1', type: '1', license: '1' }, { license: '2', type: '1', main: '1' }]],
  ],
  code: [
    ...['name', 'version', 'private', 'type', 'main', 'exports', 'bin', 'files', 'engines', 'os', 'dependencies', 'peerDependencies', 'optionalDependencies',
      'bundleDependencies', 'unknown', '/', 'Description'].flatMap((field) => inField(field)),
    ...['preinstall', 'install', 'postinstall'].flatMap((script) => inField('scripts', { [script]: '1', test: '1' }, { [script]: '2', test: '1' })
      .map(([how, sides]) => [`${script} in ${how}`, sides])),
    ['postinstall beside a script', [{ scripts: { test: '1' } }, { scripts: { test: '1', postinstall: '1' } }]],
    ['text and code', [{ description: '1', main: '1' }, { description: '2', main: '2' }]],
    // Node takes the first condition that fits.
    ['the order of conditions', [{ exports: { import: '1', default: '2' } }, { exports: { default: '2', import: '1' } }]],
  ],
})
for (const [kind, manifests] of Object.entries(MANIFESTS)) {
  test(`compared with npm, a manifest is ${kind} by the fields that differ`, async (t) => {
    const path = (name) => `node_modules/m/${name.replaceAll('/', '~')}/package.json`
    const side = (index) => ({ files: Object.fromEntries(manifests.map(([name, sides]) => [path(name), JSON.stringify({ kept: true, ...sides[index] })])) })
    assertCompared(await compareFiles(t, side(0), side(1)), { [kind]: manifests.map(([name]) => path(name)) })
  })
}

test('compared with npm, a kernel that is not there, or has the same bytes, is fine', async (t) => {
  const file = pack()
  for (const npm of [await fakeNpm(t), await fakeNpm(t, { kernel: file })]) assertCompared(await npm.run(['compare', file]), {})
})

test('a kernel is published once, with one exact command, and is there at the end', async (t) => {
  const npm = await fakeNpm(t)
  const file = pack()
  const first = await npm.run(['publish', basename(file)], { cwd: dirname(file) })
  assert.equal(first.code, 0, first.stderr)
  const command = ['publish', file, '--tag', distTag(VERSION), '--access', 'public', '--registry', npm.url, '--ignore-scripts']
  assert.deepEqual(npm.calls, [command])
  const second = await npm.run(['publish', file])
  assert.equal(second.code, 0, second.stderr)
  const other = await npm.run(['publish', pack({ time: new Date('2026-01-01') })])
  assert.equal(other.code, 1, 'the version is there with other bytes')
  assert.deepEqual(npm.calls, [command])
})

// An old run that is run again: is it there × what `latest` is.
for (const [name, isLive, latest, calls] of [
  ['is published while the latest has the same numbers', false, ahead(3), 1],
  ['is published while the latest is older', false, '0.0.10', 1],
  ['is not published while the latest is a patch ahead', false, ahead(2)],
  ['that is there with the same bytes is fine, though the latest is newer', true, ahead(0), 0],
]) {
  test(`a kernel ${name}`, async (t) => {
    const file = pack()
    const npm = await fakeNpm(t, { kernel: isLive ? file : undefined, tags: { latest } })
    const result = await npm.run(['publish', file])
    if (calls === undefined) assertStopped(result, OLDER)
    else assert.equal(result.code, 0, result.stderr)
    assert.equal(npm.calls.length, calls ?? 0)
  })
}

test('a kernel is not published while the latest cannot be read', async (t) => {
  const npm = await fakeNpm(t, { answers: { [TAGS_URL]: 500 } })
  assertStopped(await npm.run(['publish', pack()]))
  assert.deepEqual(npm.calls, [])
})

test('a package that is not this kernel is not published', async (t) => {
  const npm = await fakeNpm(t)
  for (const manifest of [{ name: CORE }, { version: '0.0.1' }, { repository: undefined }, { repository: { ...repository, url: repository.url.toUpperCase() } }]) {
    const { code } = await npm.run(['publish', pack({ manifest })])
    assert.equal(code, 1, JSON.stringify(manifest))
  }
  assert.deepEqual(npm.calls, [])
})

test('the packed kernel has its five entries, and on Linux the same files give the same bytes', async (t) => {
  const files = { 'package.json': '{}', LICENSE: 'MIT', 'kernel-lock.json': '{}', 'kernel/b.mjs': '1', 'kernel/a.mjs': '2', 'node_modules/@x/y/index.js': '3', 'node_modules/.hidden': '' }
  const [one, two] = [scratch(), scratch()]
  put(one, { ...files, 'package-lock.json': '{}', 'other/file': '' })
  put(two, Object.fromEntries(Object.entries(files).reverse()), new Date('2026-01-01'))
  const [first, second] = [one, two].map((folder, index) => { const file = join(scratch(), `new/${index}.tgz`); packKernel(folder, file); return file })
  const listed = execFileSync('tar', ['-tzf', first], { encoding: 'utf8' }).trim().split('\n').filter((path) => !path.endsWith('/'))
  assert.deepEqual(listed.sort(), Object.keys(files).map((path) => `package/${path}`).sort())
  await t.test('the same bytes', { skip: process.platform !== 'linux' && 'only on Linux' }, () => assert.ok(readFileSync(first).equals(readFileSync(second))))
})
