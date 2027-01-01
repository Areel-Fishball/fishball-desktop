import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { failureText, openLog, redact, startHost } from '../src/host.mjs'
import { createActivation, createLimit, isExternalLink, isFrameContent, isHostPage } from '../src/navigation.mjs'
import { appPaths, PRODUCT_NAME } from '../src/paths.mjs'
import { supportFolder } from '../src/platform.mjs'
import { track } from '../../../scripts/lib/cleanup.mjs'
import { detachedFrom, listProcesses, parseProcesses, socketPeers, stopRemaining, treeOf } from '../src/processes.mjs'

const mac = { skip: process.platform !== 'darwin' && 'macOS only' }
const posix = { skip: process.platform === 'win32' && 'neither such signals nor such paths' }
const ORIGIN = 'http://127.0.0.1:5000'

function tempFolder(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-shell-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** Runs a stand-in for the DSH host. */
function fakeHost(t, source) {
  const dir = tempFolder(t)
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, source)
  const paths = appPaths({ HOME: dir })
  const start = async () => {
    const host = await startHost({ entry, packages: join(dir, 'node_modules'), paths })
    track(host.child.pid)
    return host
  }
  return { dir, paths, start }
}

test('all data lives under HOME from the environment', posix, () => {
  const paths = appPaths({ HOME: '/tmp/clean' }, undefined, 'darwin')
  assert.equal(paths.dshHome, '/tmp/clean/Library/Application Support/fishball-desktop/dsh')
  for (const path of Object.values(paths)) assert.ok(path.startsWith('/tmp/clean/Library/Application Support/fishball-desktop'))
})

test('people see one name everywhere', () => {
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
  assert.equal(JSON.parse(read('package.json')).productName, PRODUCT_NAME)
  const entry = read('installer/linux/fishball-desktop.desktop')
  assert.match(entry, new RegExp(`^Name=${PRODUCT_NAME}$`, 'm'))
  // Electron takes the class of its windows from here. Without a match, a Linux dock would not know the window's icon.
  assert.equal(`${/^StartupWMClass=(.*)$/m.exec(entry)[1]}.desktop`, JSON.parse(read('package.json')).desktopName)
  for (const page of ['setup', 'starting']) assert.ok(read(`src/${page}.html`).includes(`<title>${PRODUCT_NAME}</title>`))
  assert.ok(read('bin/node').includes(`/MacOS/${PRODUCT_NAME}}`))
})

test('data under the old, capitalized name stays in use', posix, (t) => {
  const support = '/tmp/clean/Library/Application Support'
  const rootWith = (...folders) => appPaths({ HOME: '/tmp/clean' }, (path) => folders.some((name) => path === `${support}/${name}/dsh`), 'darwin').root
  // A case-sensitive volume, where the names are two folders.
  assert.equal(rootWith('Fishball-desktop'), `${support}/Fishball-desktop`)
  assert.equal(rootWith('Fishball-desktop', 'fishball-desktop'), `${support}/fishball-desktop`)

  // The volume of this computer, whichever kind it is.
  const home = tempFolder(t)
  const old = join(supportFolder({ HOME: home }), 'Fishball-desktop/dsh')
  mkdirSync(old, { recursive: true })
  assert.equal(realpathSync.native(appPaths({ HOME: home }).dshHome), realpathSync.native(old))
})

test('the window stays on the host', () => {
  assert.ok(isHostPage(`${ORIGIN}/x?y#z`, ORIGIN))
  for (const url of ['http://127.0.0.1:5001/', 'http://localhost:5000/', 'https://127.0.0.1:5000/', 'http://127.0.0.1:5000.evil.test/',
    'http://127.0.0.1:5000@evil.test/', `blob:${ORIGIN}/id`, 'file:///etc/hosts', 'javascript:1', 'nonsense']) assert.ok(!isHostPage(url, ORIGIN), url)
  assert.ok(!isHostPage(`${ORIGIN}/`, undefined), 'nothing before the host is known')
})

test('only web links leave the app, one for each click', () => {
  assert.ok(isExternalLink('https://example.com/', ORIGIN))
  for (const url of ['file:///etc/hosts', 'smb://server/share', 'vscode://file/x', 'mailto:a@b.c', 'javascript:1', 'about:blank', `${ORIGIN}/api`]) {
    assert.ok(!isExternalLink(url, ORIGIN), url)
  }
  for (const url of ['file:///etc/hosts', 'vscode://file/x']) assert.ok(!isFrameContent(url), url)

  let time = 0
  const activation = createActivation(() => time)
  assert.ok(!activation.consume(), 'no click yet')
  activation.record('mouseMove')
  assert.ok(!activation.consume(), 'moving is not clicking')
  activation.record('mouseUp')
  assert.ok(activation.consume())
  assert.ok(!activation.consume(), 'used up')
  activation.record('rawKeyDown')
  time = 6_000
  assert.ok(!activation.consume(), 'too long ago')

  const [own, other] = ['https://own.example/a', 'https://other.example/']
  activation.record('rawKeyDown')
  assert.ok(!activation.consume(other), 'the user typed into Fishball, and a frame wants to use that')
  activation.announce(own)
  assert.ok(!activation.consume(other))
  assert.ok(activation.consume(own))
  activation.record('mouseUp')
  assert.ok(!activation.consume(own), 'announced once, opened once')
  activation.record('mouseUp', true)
  assert.ok(activation.consume(other), 'a click inside the frame')
  assert.ok(!activation.consume(other))
})

test('ours are found by path, parent and age, never by name', () => {
  const at = 'Thu Dec 24 16:07:12 2026'
  const key = '/Users/me/Library/Application Support/DeepSeek Harness/Computer Use/abc/DSH Computer Use.app/Contents/MacOS/dsh-cua-native'
  const processes = parseProcesses([
    `  10     1 ${at}     /Apps/A B.app/Contents/MacOS/A B`,
    `  11    10 ${at}     /bin/sh`,
    `  12    11 ${at}     /bin/sleep`,
    `  20     1 ${at}     /mine/node_modules/x/dsh-cua-native`,
    `  21     1 ${at}     /other/node_modules/x/dsh-cua-native`,
    `  22     1 ${at}     ${key}`,
    `  23     1 ${at}     ${key.replace('abc', 'def')}`,
    `  24     1 Thu Dec 24 02:13:55 2026     ${key}`,
    `  25    10 ${at}     /mine/node_modules/x/rg`,
  ].join('\n'))
  assert.equal(processes[0].path, '/Apps/A B.app/Contents/MacOS/A B')
  assert.deepEqual(treeOf(processes, 10).map((item) => item.pid), [10, 11, 25, 12])
  const folders = ['/mine/node_modules/', '/DeepSeek Harness/Computer Use/abc/']
  assert.deepEqual(detachedFrom(processes, folders, Date.parse(at)).map((item) => item.pid), [20, 22])
})

test('connected processes are read from lsof', () => {
  const listing = 'p5\nf1\nd0xa\nn/tmp/x.sock\nf2\nd0xb\nn/tmp/x.sock\np6\nf3\nd0xc\nn->0xb\np7\nf3\nd0xd\nn->0xe\n'
  assert.deepEqual(socketPeers(listing, 5), [6])
  assert.deepEqual(socketPeers(listing, 7), [])
})

test('a list of processes that fails for a moment is asked for again', mac, async (t) => {
  const dir = tempFolder(t)
  const ps = join(dir, 'ps')
  writeFileSync(ps, `#!/bin/sh\nif [ ! -e "${dir}/failed" ]; then touch "${dir}/failed"; echo "ps: stdout: No buffer space available" >&2; exit 1; fi\nexec /bin/ps "$@"\n`, { mode: 0o755 })
  assert.ok((await listProcesses(ps)).some((item) => item.pid === process.pid))
  await assert.rejects(listProcesses('/usr/bin/false', 2))
})

test('a detached process is stopped unless somebody else is connected to it', mac, async (t) => {
  const packages = join(tempFolder(t), 'node_modules')
  mkdirSync(packages, { recursive: true })
  // The real thing is a program inside our folder, so run a copy of Node from there.
  const program = join(packages, 'helper')
  copyFileSync(process.execPath, program)
  const socket = join('/tmp', `fishball-test-${process.pid}.sock`)
  t.after(() => rmSync(socket, { force: true }))
  const since = Math.floor(Date.now() / 1000) * 1000
  const listen = `require('net').createServer(()=>{}).listen(${JSON.stringify(socket)})`
  // Started through a shell that ends at once, which leaves it without a parent.
  spawn('/bin/sh', ['-c', '"$0" -e "$1" >/dev/null 2>&1 &', program, listen], { stdio: 'ignore' })
  const find = async () => detachedFrom(await listProcesses(), [packages + '/'], since)
  const until = async (check) => { for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise((done) => setTimeout(done, 100)) } assert.fail('timed out') }
  await until(async () => existsSync(socket) && (await find()).length === 1)
  t.after(async () => { for (const { pid } of await find()) process.kill(pid, 'SIGKILL') })
  for (const { pid } of await find()) track(pid)

  const client = spawn(process.execPath, ['-e', `require('net').connect(${JSON.stringify(socket)}).on('connect',()=>console.log('up'))`])
  t.after(() => client.kill('SIGKILL'))
  track(client.pid)
  await new Promise((done) => client.stdout.once('data', done))
  await stopRemaining([], packages, since, { graceMs: 300 })
  assert.equal((await find()).length, 1, 'still used by the client')

  client.kill('SIGKILL')
  await stopRemaining([], packages, since, { graceMs: 300 })
  assert.equal((await find()).length, 0)
})

test('the token stays out of the log', async (t) => {
  assert.equal(redact('x http://127.0.0.1:1/?token=abc_-1&a=b y'), 'x http://127.0.0.1:1/?token=[hidden]&a=b y')
  const { paths, start } = fakeHost(t, `
    process.stdout.write('dsh web: http://127.0.0.1:4242/?tok')
    setTimeout(() => process.stdout.write('en=s3cret\\n'), 50)
    console.error('again http://127.0.0.1:4242/?token=s3cret')
    setInterval(() => {}, 1000)`)
  const host = await start()
  assert.equal(await host.ready, 'http://127.0.0.1:4242/?token=s3cret')
  await host.stop()
  const log = readFileSync(paths.hostLog, 'utf8')
  assert.match(log, /token=\[hidden\]/)
  assert.doesNotMatch(log, /s3cret/)
  // Windows has no such bits. There the user's folder is closed to others.
  if (process.platform !== 'win32') assert.equal(statSync(paths.hostLog).mode & 0o077, 0, 'readable by its owner only')
})

test('a host that fails gives an error without its output', async (t) => {
  const { paths, start } = fakeHost(t, `console.error('details'); process.exitCode = 3`)
  const host = await start()
  await assert.rejects(host.ready, { message: 'The Fishball host ended with code 3 before it was ready.' })
  await host.stop()
  assert.match(readFileSync(paths.hostLog, 'utf8'), /details/)
})

test('stopping takes the children along', mac, async (t) => {
  const { start } = fakeHost(t, `
    import { spawn, spawnSync } from 'node:child_process'
    // Its own process group, and it ignores SIGTERM.
    spawn('/bin/sh', ['-c', 'trap "" TERM; while :; do sleep 1; done'], { detached: true, stdio: 'ignore' })
    console.log('http://127.0.0.1:4242/?token=x')
    process.on('SIGTERM', () => process.exit(0))`)
  const host = await start()
  await host.ready
  const tree = treeOf(await listProcesses(), process.pid).filter((item) => item.path === '/bin/sh')
  assert.ok(tree.length >= 1)
  await host.stop()
  const left = (await listProcesses()).filter((item) => tree.some((old) => old.pid === item.pid))
  assert.deepEqual(left, [])
})

test('a crash takes the children along too', posix, async (t) => {
  const { dir, start } = fakeHost(t, `
    import { spawn } from 'node:child_process'
    import { writeFileSync } from 'node:fs'
    // As a dev server: in the background, and it starts another program later on.
    const child = spawn('/bin/sh', ['-c', 'sleep 8; sleep 300'], { detached: true, stdio: 'ignore' })
    writeFileSync(new URL('child', import.meta.url), String(child.pid))
    console.log('http://127.0.0.1:4242/?token=x')
    setTimeout(() => process.kill(process.pid, 'SIGKILL'), 7000)`)
  const host = await start()
  await host.ready
  const pid = Number(readFileSync(join(dir, 'child'), 'utf8'))
  track(pid)
  assert.match(await host.exited, /SIGKILL/)
  await new Promise((done) => setTimeout(done, 2_000))
  const before = treeOf(await listProcesses(), pid)
  assert.equal(before.length, 2, 'they outlive the host')
  await host.stop()
  const now = await listProcesses()
  assert.deepEqual(before.filter((item) => now.some((other) => other.pid === item.pid)), [])
})

test('after a crash on Windows no process is ended by its old number', posix, async (t) => {
  const { dir, start } = fakeHost(t, `console.log('http://127.0.0.1:4242/?token=x'); setTimeout(() => process.exit(7), 300)`)
  const calls = join(dir, 'calls')
  mkdirSync(join(dir, 'System32'))
  writeFileSync(join(dir, 'System32/taskkill.exe'), `#!/bin/sh\necho "$@" >> '${calls}'\n`, { mode: 0o755 })
  const { platform } = process
  const { SystemRoot } = process.env
  t.after(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    if (SystemRoot === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = SystemRoot
  })
  process.env.SystemRoot = dir
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const host = await start()
  assert.match(await host.exited, /code 7/)
  await host.stop()
  await new Promise((done) => setTimeout(done, 500))
  assert.equal(existsSync(calls), false, 'Windows may have given the number to another program')

  // Its channel closes a moment before its end is known.
  writeFileSync(join(dir, 'entry.mjs'), `console.log('http://127.0.0.1:4242/?token=x'); setTimeout(() => { process.disconnect(); setTimeout(() => process.exit(0), 300) }, 100)`)
  const ending = await start()
  await new Promise((done) => ending.child.once('disconnect', done))
  await ending.stop()
  await new Promise((done) => setTimeout(done, 500))
  assert.equal(existsSync(calls), false)
})

test('a page that ends again and again is loaded a few times a minute', () => {
  let time = 0
  const may = createLimit(2, () => time)
  assert.deepEqual([may(), may(), may()], [true, true, false])
  time = 61_000
  assert.ok(may())
})

test('a full disk ends neither the app nor a running host', async (t) => {
  const file = join(tempFolder(t), 'logs/host.log')
  const log = openLog(file)
  // As the stream does when a line cannot be written. Unheard, it would end the app.
  log.destroy(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }))
  await new Promise((done) => log.once('close', done))
  log.write('later')
  log.end()

  const { paths, start } = fakeHost(t, `console.log('http://127.0.0.1:4242/?token=x'); setInterval(() => {}, 1000)`)
  mkdirSync(paths.portFile, { recursive: true }) // so it cannot be written
  const host = await start()
  await host.ready
  await new Promise((done) => setTimeout(done, 100))
  await host.stop()
})

test('a full disk is said in plain words', () => {
  const space = 10 ** 9
  const full = Object.assign(new Error('ENOSPC: no space left on device, mkdir'), { code: 'ENOSPC' })
  for (const [error, free] of [[full, space], [new Error('The Fishball host ended with code 1 before it was ready.'), 0]]) {
    assert.match(failureText(error, { logFile: '/x/host.log', free }).message, /disk is full/)
    assert.match(failureText(error, { logFile: '/x/host.log', free, isChinese: true }).message, /磁盘空间不够/)
    assert.doesNotMatch(failureText(error, { logFile: '/x/host.log', free }).detail, /ENOSPC|code 1/)
  }
  assert.match(failureText(new Error('The Fishball host ended with code 1.'), { logFile: '/x/host.log', free: 0 }).detail, /host\.log/, 'only likely')
  const refused = failureText(Object.assign(new Error('EACCES: permission denied, mkdir'), { code: 'EACCES' }), { logFile: '/x/host.log', free: 5 * 2 ** 20 })
  assert.deepEqual([refused.message, /EACCES/.test(refused.detail)], ['Fishball could not run', true])
  const other = failureText(new Error('The Fishball host ended with code 1.'), { logFile: '/x/host.log', free: space })
  assert.equal(other.message, 'Fishball could not run')
  assert.match(other.detail, /ended with code 1[^]*host\.log/)
})

test('the message that Fishball cannot run, and its buttons, are in the language of the computer', () => {
  const error = new Error('The Fishball host ended with code 1.')
  for (const free of [0, 10 ** 9]) {
    assert.deepEqual(failureText(error, { logFile: '/x/host.log', free }).buttons, ['Quit', 'Quit and Show Log', 'Download Again'])
    const chinese = failureText(error, { logFile: '/x/host.log', free, isChinese: true })
    assert.deepEqual(chinese.buttons, ['退出', '退出并显示日志', '重新下载'])
    assert.equal(failureText(error, { logFile: '/x/host.log', free, isTest: true }).buttons[3], 'Return to the Release', 'only a test version has a way back')
    assert.match(chinese.message, /鱼丸无法运行/)
    assert.match(chinese.detail, /日志[^]*host\.log/)
  }
})

test('the last port is used again only while it is free', async (t) => {
  const { paths, start } = fakeHost(t, `
    console.log('http://127.0.0.1:' + (Number(process.argv.at(-1)) || 4343) + '/?token=x')
    setInterval(() => {}, 1000)`)
  const portOf = async () => { const host = await start(); const url = await host.ready; await host.stop(); return new URL(url).port }
  assert.equal(await portOf(), '4343', 'any port on the first run')
  const server = createServer()
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address()
  writeFileSync(paths.portFile, String(port))
  assert.equal(await portOf(), '4343', 'taken')
  await new Promise((done) => server.close(done))
  writeFileSync(paths.portFile, String(port))
  assert.equal(await portOf(), String(port))
})

test('uninstalling a shipped plugin removes the link and never the package', (t) => {
  const dir = tempFolder(t)
  const shipped = join(dir, 'app/fishball-generic')
  const profile = join(dir, 'profile')
  mkdirSync(shipped, { recursive: true })
  mkdirSync(join(profile, 'node_modules'), { recursive: true })
  writeFileSync(join(shipped, 'package.json'), '{}')
  symlinkSync(shipped, join(profile, 'node_modules/fishball-generic'))
  const manifest = { dependencies: { 'fishball-generic': `link:${shipped}`, mine: '1.0.0', linked: 'link:/elsewhere' }, fishballDesktop: { seen: ['fishball-generic', 'mine'] } }
  writeFileSync(join(profile, 'package.json'), JSON.stringify(manifest))
  // As DSH calls it, in an app whose pnpm only says how it was called.
  const pnpm = join(dir, 'The App/lib/pnpm/bin/pnpm.mjs')
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../../../kernel/package-manager.mjs', import.meta.url)), ...args],
    { cwd: profile, env: { PATH: '/usr/bin:/bin', FISHBALL_PNPM: pnpm }, encoding: 'utf8' })
  const addPnpm = () => {
    mkdirSync(join(pnpm, '..'), { recursive: true })
    writeFileSync(pnpm, 'console.log(JSON.stringify(process.argv.slice(2)), process.cwd()); process.exitCode = 7')
  }

  assert.equal(run('remove', 'fishball-generic', '--config.registry=https://registry.npmjs.org/').status, 0)
  assert.ok(existsSync(join(shipped, 'package.json')))
  assert.equal(existsSync(join(profile, 'node_modules/fishball-generic')), false)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')).dependencies), ['mine', 'linked'])

  // The user's own packages, and everything else, are pnpm's business.
  assert.equal(run('remove', 'mine').status, 127, 'fishball-core explains this code')
  addPnpm()
  for (const args of [['remove', 'mine'], ['remove', 'linked'], ['add', 'fishball-generic'], ['pack', '--out', 'a b.tgz']]) {
    const { status, stdout } = run(...args)
    assert.equal(status, 7, args.join(' '))
    assert.equal(stdout, `${JSON.stringify(args)} ${profile}\n`)
  }
})
