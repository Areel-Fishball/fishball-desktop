/**
 * The tools in the packaged app, as DSH, plugins and MCP servers use them on a Mac that has none: only macOS's own folders on
 * PATH, a new home, and a registry on this computer. Needs `npm run package:mac`.
 */
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, globSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { Readable } from 'node:stream'
import { after, before, describe, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { npmGlobals, toolPath } from '../../apps/desktop/src/tools.mjs'
import { APP_BUNDLE, MAC_PROGRAM } from '../../scripts/lib/app.mjs'
import { track } from '../../scripts/lib/cleanup.mjs'
import { installedKernel, pinnedKernel } from '../../scripts/lib/kernel-registry.mjs'

const NPM_GLOBALS = npmGlobals().replace('${HOME}/', '')

const APP = realpathSync(join(APP_BUNDLE, 'Contents/Resources/app'))
const BINARY = realpathSync(MAC_PROGRAM)
/** The kernel's part of it. */
const KERNEL = join(await installedKernel(pinnedKernel()), 'kernel')
const FISHBALL_PNPM = join(APP, 'lib/pnpm/bin/pnpm.mjs')
const { installedBy } = await import(join(KERNEL, 'repair.mjs'))

const write = (file, content, mode) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content), { mode }) }

/** What the packages in the registry hold. */
const PACKAGES = {
  'tools-test-plugin': { 'package.json': { dependencies: { 'tools-test-script': '^1.0.0' } }, 'index.js': 'module.exports = require("tools-test-script")' },
  // Its install script needs `node` on PATH.
  'tools-test-script': { 'package.json': { scripts: { postinstall: 'node make.js' } }, 'make.js': 'require("fs").writeFileSync("index.js", "module.exports = 42")' },
  // Random, so that it stays this large when packed.
  'tools-test-large': { 'package.json': {}, 'data.bin': randomBytes(2_000_000), 'index.js': 'module.exports = require("fs").statSync(__dirname + "/data.bin").size' },
  'tools-test-mcp': { 'package.json': { bin: 'cli.js' }, 'cli.js': '#!/usr/bin/env node\nconsole.log("answers " + process.argv[2] + " " + Boolean(process.versions.electron))' },
}

describe('the tools in the app', () => {
  let temp, home, env, registry, url, hang, slow
  /** The registry has these versions of every package. */
  let versions = ['1.0.0']
  /** Runs a tool with nothing on its input, as DSH does. The registry answers meanwhile, so this must not block. */
  const run = (command, args, options) => new Promise((done) => {
    const child = execFile(command, args, { env, timeout: 60_000, killSignal: 'SIGKILL', ...options }, (error, stdout, stderr) => done({ status: error ? error.code ?? error.signal : 0, stdout, stderr }))
    child.stdin.end()
    if (child.pid) track(child.pid)
  })
  const good = async (running) => { const result = await running; assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`); return result.stdout.trim() }
  /** As the kernel's host.mjs hands it to DSH. */
  const manager = (cwd, ...args) => run(BINARY, [join(KERNEL, 'package-manager.mjs'), ...args], { cwd, env: { ...env, ELECTRON_RUN_AS_NODE: '1' } })
  const profile = (name) => { const dir = join(temp, name); write(join(dir, 'package.json'), { name, private: true }); return dir }
  const answer = (dir) => good(run('node', ['-p', 'require("tools-test-plugin")'], { cwd: dir }))
  const contents = () => globSync('{bin,bin-no-xcode,lib}/**/*', { cwd: APP }).map((file) => { const { size, mtimeMs } = lstatSync(join(APP, file)); return `${file} ${size} ${mtimeMs}` }).sort()
  /** As if pnpm 10 had installed the plugins. */
  const makeOld = (dir) => {
    const state = join(dir, 'node_modules/.modules.yaml')
    writeFileSync(state, readFileSync(state, 'utf8').replace(/(storeDir.*)\/v11/, '$1/v10'))
    assert.equal(installedBy(dir), '10')
  }
  /** With the app's Node, as in the host. Another home has its own settings, and an empty store. */
  const repairIn = (dir, home) => good(run(BINARY, ['--input-type=module', '-e',
    `import { repairProfile } from ${JSON.stringify(join(KERNEL, 'repair.mjs'))}; await repairProfile(${JSON.stringify(dir)})`],
  { env: { ...env, HOME: home, ELECTRON_RUN_AS_NODE: '1' } }))
  let untouched

  before(async () => {
    temp = realpathSync(mkdtempSync(join(tmpdir(), 'fishball tools ')))
    home = join(temp, 'home')
    mkdirSync(home)
    const tarballs = new Map(Object.entries(PACKAGES).flatMap(([name, files]) => ['1.0.0', '1.0.1'].map((version) => {
      const folder = join(temp, 'packages', `${name}-${version}`, 'package')
      for (const [file, content] of Object.entries(files)) write(join(folder, file), file === 'package.json' ? { name, version, ...content } : content, 0o755)
      return [`${name}-${version}.tgz`, execFileSync('tar', ['-czf', '-', '-C', dirname(folder), 'package'], { maxBuffer: 8e6 })]
    })))
    registry = createServer((request, response) => {
      const [, name, file] = decodeURIComponent(request.url).split('/')
      if (hang) return
      if (!(name in PACKAGES)) return response.writeHead(404).end('{}')
      if (file && slow) {
        const parts = Readable.from((async function* () {
          const tarball = tarballs.get(file)
          const size = Math.ceil(tarball.length / slow)
          for (let at = 0; at < tarball.length; at += size) { yield tarball.subarray(at, at + size); await sleep(500) }
        })())
        response.setHeader('content-length', tarballs.get(file).length)
        return parts.pipe(response)
      }
      if (file) return response.end(tarballs.get(file))
      const manifests = versions.map((version) => {
        const tarball = tarballs.get(`${name}-${version}.tgz`)
        const manifest = JSON.parse(readFileSync(join(temp, 'packages', `${name}-${version}`, 'package/package.json'), 'utf8'))
        const dist = { tarball: `${url}/${name}/${name}-${version}.tgz`, integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`, shasum: createHash('sha1').update(tarball).digest('hex') }
        return [version, { ...manifest, dist, ...manifest.scripts && { hasInstallScript: true } }]
      })
      const time = '2026-01-01T00:00:00Z'
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ name, 'dist-tags': { latest: versions.at(-1) }, versions: Object.fromEntries(manifests), time: { created: time, modified: time, ...Object.fromEntries(versions.map((version) => [version, time])) } }))
    })
    // As a proxy it only ever hangs.
    registry.on('connect', (_request, socket) => { if (hang === 'tunnel') socket.write('HTTP/1.1 200 OK\r\n\r\n') })
    registry.listen(0, '127.0.0.1')
    await once(registry, 'listening')
    url = `http://127.0.0.1:${registry.address().port}`
    write(join(home, '.npmrc'), `registry=${url}/\n`)
    env = { FISHBALL_PNPM, HOME: home, TMPDIR: tmpdir(), PATH: toolPath(APP, '/usr/bin:/bin:/usr/sbin:/sbin', { xcodeTools: false, globals: join(home, NPM_GLOBALS) }) }
    untouched = contents()
  })
  after(() => {
    registry?.closeAllConnections()
    registry?.close()
    rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
  })

  test('node, npm, npx and pnpm run on the app itself', async () => {
    assert.equal(await good(run('node', ['-p', 'process.execPath'])), BINARY)
    assert.equal(await good(run('/usr/bin/env', ['node', '-p', '6*7'])), '42')
    const pinned = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).devDependencies
    for (const name of ['npm', 'npx', 'pnpm']) assert.equal(await good(run(name, ['--version'])), pinned[name === 'pnpm' ? 'pnpm' : 'npm'], name)
  })

  test('no link leads out of the app or nowhere', () => {
    const links = globSync('{bin,bin-no-xcode,lib}/**/{*,.*}{,/*}', { cwd: APP }).map((file) => join(APP, file)).filter((file) => lstatSync(file).isSymbolicLink())
    assert.deepEqual(links.filter((file) => isAbsolute(readlinkSync(file)) || !realpathSync(file).startsWith(APP + sep)), [])
    assert.ok(links.length > 0, 'the links are looked at')
  })

  test("a project's scripts do not run as the app's Node, but find it", async () => {
    const dir = profile('project')
    write(join(dir, 'package.json'), { name: 'project', scripts: { show: 'echo "as node: [$ELECTRON_RUN_AS_NODE]" && node -p "6*7"' } })
    for (const name of ['npm', 'pnpm']) assert.match(await good(run(name, ['run', 'show'], { cwd: dir })), /as node: \[\]\n42/, name)
  })

  test('a plugin is installed, its scripts wait for a yes, and it is removed', async () => {
    const dir = profile('plugin profile')
    const first = await manager(dir, 'add', 'tools-test-plugin@1.0.0')
    assert.notEqual(first.status, 0)
    assert.match(first.stdout + first.stderr, /ERR_PNPM_IGNORED_BUILDS|Ignored build scripts/)
    write(join(dir, 'pnpm-workspace.yaml'), 'allowBuilds:\n  tools-test-script: true\n')
    await good(manager(dir, 'add', 'tools-test-plugin@1.0.0'))
    assert.equal(await answer(dir), '42')
    assert.match(await good(manager(dir, 'view', 'tools-test-plugin', 'name', 'version', '--json')), /1\.0\.0/)
    await good(manager(dir, 'remove', 'tools-test-plugin'))
    assert.equal(existsSync(join(dir, 'node_modules/tools-test-plugin')), false)
    assert.equal((await manager(dir, 'add', 'tools-test-missing')).status, 1, 'a failure is reported')
  })

  test("a folder is packed with fishball-core's options and installed", async () => {
    const folder = join(temp, 'my own plugin')
    write(join(folder, 'package.json'), { name: 'tools-test-own', version: '1.0.0', main: 'index.js', dependencies: { 'tools-test-mcp': '1.0.0' } })
    write(join(folder, 'index.js'), 'module.exports = 1')
    const file = join(temp, 'own.tgz')
    await good(manager(folder, 'pack', '--config.ignore-scripts=true', '--config.ignore-pnpmfile=true', '--config.pm-on-fail=ignore',
      '--config.manage-package-manager-versions=false', '--config.package-manager-strict=false', '--out', file))
    const dir = profile('own')
    await good(manager(dir, 'add', file))
    assert.equal(await good(run('node', ['-p', 'require("tools-test-own")'], { cwd: dir })), '1')
  })

  test('an MCP server starts with npx, and a global command is kept outside the app', async () => {
    assert.equal(await good(run('npx', ['-y', 'tools-test-mcp', 'once'], { cwd: temp })), 'answers once true')
    await good(run('npm', ['install', '--global', 'tools-test-mcp'], { cwd: temp }))
    assert.ok(existsSync(join(home, NPM_GLOBALS, 'bin/tools-test-mcp')))
    assert.equal(await good(run('tools-test-mcp', ['global'])), 'answers global true')
  })

  test('two installations at once', async () => {
    const results = await Promise.all(['one', 'two'].map(async (name) => {
      const dir = profile(name)
      write(join(dir, 'pnpm-workspace.yaml'), 'allowBuilds:\n  tools-test-script: true\n')
      const child = spawn(BINARY, [join(KERNEL, 'package-manager.mjs'), 'add', 'tools-test-plugin'], { cwd: dir, env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' })
      track(child.pid)
      const [code] = await once(child, 'exit')
      return [code, await answer(dir)]
    }))
    assert.deepEqual(results, [[0, '42'], [0, '42']])
  })

  test('cancelling ends pnpm', async (t) => {
    hang = true
    t.after(() => { hang = false; registry.closeAllConnections() })
    const child = spawn(BINARY, [join(KERNEL, 'package-manager.mjs'), 'add', 'tools-test-hangs'], { cwd: profile('cancelled'), env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' })
    track(child.pid)
    const asked = once(registry, 'request')
    const exited = once(child, 'exit')
    await asked
    const since = Date.now()
    child.kill('SIGTERM')
    await exited
    assert.ok(Date.now() - since < 5_000)
  })

  test('plugins of an older pnpm are repaired, but not without a network', async (t) => {
    const dir = profile('old')
    write(join(dir, 'pnpm-workspace.yaml'), 'allowBuilds:\n  tools-test-script: true\n')
    await good(manager(dir, 'add', 'tools-test-plugin'))
    makeOld(dir)
    // What the app adds to the manifest at every start, and pnpm's lockfile does not know.
    const shipped = ['fishball-core', 'fishball-generic', 'fishball-local-agents', 'fishball-notifications']
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    for (const name of shipped) {
      write(join(temp, 'shipped', name, 'package.json'), { name, version: '1.3.1' })
      manifest.dependencies[name] = `link:${join(temp, 'shipped', name)}`
      symlinkSync(join(temp, 'shipped', name), join(dir, 'node_modules', name))
    }
    write(join(dir, 'package.json'), manifest)
    assert.doesNotMatch(readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8'), /fishball-/)
    versions = ['1.0.0', '1.0.1']
    t.after(() => { versions = ['1.0.0'] })
    assert.notEqual((await manager(dir, 'add', 'tools-test-mcp')).status, 0, 'pnpm refuses to go on')
    const repair = (home) => repairIn(dir, home)
    const offline = join(temp, 'offline home')
    write(join(offline, '.npmrc'), 'registry=http://127.0.0.1:9/\n')
    await repair(offline)
    assert.equal(installedBy(dir), '10')
    assert.equal(await answer(dir), '42', 'it still runs')
    // A network that takes connections and never answers.
    const proxied = `registry=https://registry.example/\nhttps-proxy=${url}`
    for (const [kind, settings] of [['registry', `registry=${url}/`], ['proxy', proxied], ['tunnel', proxied]]) {
      const silent = join(temp, 'silent home')
      write(join(silent, '.npmrc'), settings)
      hang = kind
      const since = Date.now()
      await repair(silent)
      hang = false
      registry.closeAllConnections()
      assert.equal(installedBy(dir), '10')
      assert.ok(Date.now() - since < 20_000, `the app starts soon, ${kind}: ${Date.now() - since} ms`)
    }
    await repair(home)
    assert.equal(installedBy(dir), '11')
    assert.equal(await answer(dir), '42')
    const installed = globSync('node_modules/{tools-test-plugin,.pnpm/tools-test-script*/node_modules/tools-test-script}/package.json', { cwd: dir })
    assert.deepEqual(installed.map((file) => JSON.parse(readFileSync(join(dir, file), 'utf8')).version), ['1.0.0', '1.0.0'], 'no newer versions')
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')), manifest)
    for (const name of shipped) assert.equal(realpathSync(join(dir, 'node_modules', name)), join(temp, 'shipped', name))
    await good(manager(dir, 'add', 'tools-test-mcp'))
    await good(manager(dir, 'remove', 'tools-test-plugin'))
  })

  test('a slow network is given the time that a large plugin needs', async (t) => {
    const dir = profile('slow')
    await good(manager(dir, 'add', 'tools-test-large'))
    makeOld(dir)
    slow = 50
    t.after(() => { slow = undefined })
    const slowHome = join(temp, 'slow home')
    write(join(slowHome, '.npmrc'), `registry=${url}/\n`)
    const since = Date.now()
    await repairIn(dir, slowHome)
    assert.ok(Date.now() - since > 22_000, 'it was slow')
    assert.equal(installedBy(dir), '11')
    assert.equal(await good(run('node', ['-p', 'require("tools-test-large")'], { cwd: dir })), '2000000')
  })

  test('nothing was written into the app', () => assert.deepEqual(contents(), untouched))
})
