/** Which tools a host finds, and the repair of plugins from another pnpm. `test/app/tools.test.mjs` runs the real tools. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { installedBy, repairProfile, undoRepair } from '../../../kernel/repair.mjs'
import { addTools, hasXcodeTools, toolPath } from '../src/tools.mjs'

const BIN = fileURLToPath(new URL('../bin', import.meta.url))
const NO_XCODE = fileURLToPath(new URL('../bin-no-xcode', import.meta.url))
const FINDER = '/usr/bin:/bin:/usr/sbin:/sbin'

function tempFolder(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fishball tools-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const write = (file, content, mode) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, content, { mode }) }

test("the user's own tools win, and macOS's placeholders do not", () => {
  const options = { xcodeTools: true, globals: '/g' }
  assert.equal(toolPath('/A B', FINDER, options), `${FINDER}:/A B/bin:/g/bin`)
  assert.equal(toolPath('/A B', undefined, options), `${FINDER}:/A B/bin:/g/bin`)
  const without = { ...options, xcodeTools: false }
  assert.equal(toolPath('/A B', `/opt/homebrew/bin:${FINDER}`, without), `/opt/homebrew/bin:/A B/bin-no-xcode:${FINDER}:/A B/bin:/g/bin`)
  assert.equal(toolPath('/A B', '/bin', without), '/bin:/A B/bin-no-xcode:/A B/bin:/g/bin')
  assert.equal(toolPath('/A B', toolPath('/A B', FINDER, options), options), `${FINDER}:/A B/bin:/g/bin`, 'only once')
})

test('Apple\'s command line tools count only when their git is there', async (t) => {
  const dir = tempFolder(t)
  const select = join(dir, 'xcode-select')
  const ask = () => hasXcodeTools({ platform: 'darwin', command: select })
  assert.equal(await ask(), false, 'no such command')
  write(select, '#!/bin/sh\necho "xcode-select: error: unable to get active developer directory" >&2\nexit 2\n', 0o755)
  assert.equal(await ask(), false, 'not installed')
  writeFileSync(select, `#!/bin/sh\necho "${dir}/Tools"\n`)
  assert.equal(await ask(), false, 'removed by hand')
  write(join(dir, 'Tools/usr/bin/git'), '')
  assert.equal(await ask(), true)
})

test('the commands start the app as Node, from a folder with spaces', (t) => {
  const dir = tempFolder(t)
  const app = join(dir, 'My Apps/Fishball Desktop.app/Contents')
  const bin = join(app, 'Resources/app/bin')
  mkdirSync(bin, { recursive: true })
  cpSync(BIN, bin, { recursive: true })
  write(join(app, 'MacOS/Fishball Desktop'), '#!/bin/sh\necho "$ELECTRON_RUN_AS_NODE"\nfor item; do echo "$item"; done\nexit 5\n', 0o755)
  const run = (name, env) => spawnSync(name, ['a b', '', '*'], { env: { PATH: `/usr/bin:/bin:${bin}`, ...env }, encoding: 'utf8' })
  const lib = join(app, 'Resources/app/lib')
  for (const [name, script] of [['npm', 'npm/bin/npm-cli.js'], ['npx', 'npm/bin/npx-cli.js'], ['pnpm', 'pnpm/bin/pnpm.mjs']]) {
    // An installed one of the machine that runs this test would win.
    const { status, stdout } = run(join(bin, name))
    assert.equal(status, 5, name)
    assert.deepEqual(stdout.split('\n'), ['1', `${lib}/${script}`, 'a b', '', '*', ''], name)
  }
  assert.deepEqual(run(join(bin, 'node')).stdout.split('\n'), ['1', 'a b', '', '*', ''])
  // In a checkout the app is elsewhere.
  assert.equal(spawnSync(join(bin, 'node'), ['-p', '6*7'], { env: { PATH: FINDER, FISHBALL_NODE: process.execPath }, encoding: 'utf8' }).stdout, '42\n')
})

test('a session starts Electron programs as such, and the app\'s own tools as Node', async (t) => {
  const dir = tempFolder(t)
  const env = { HOME: dir, PATH: FINDER, ELECTRON_RUN_AS_NODE: '1' }
  write(join(dir, 'user.sh'), 'export FROM_USER=yes')
  const show = 'echo "[$ELECTRON_RUN_AS_NODE][$BASH_ENV][$FROM_USER]"'
  const session = async (more) => {
    const host = { ...env, ...more }
    await addTools(join(BIN, '..'), host)
    return spawnSync('bash', ['-c', show], { env: host, encoding: 'utf8' }).stdout.trim()
  }
  assert.equal(await session(), '[][][]')
  assert.equal(await session({ BASH_ENV: join(dir, 'user.sh') }), `[][${join(dir, 'user.sh')}][yes]`)

  // `npm start` runs its script with this shell.
  const shell = join(BIN, 'lib/sh')
  assert.equal(spawnSync(shell, ['-c', show], { env, encoding: 'utf8' }).stdout.trim(), '[][][]')
  for (const name of ['npm', 'npx', 'pnpm']) assert.match(readFileSync(join(BIN, name), 'utf8'), /script_shell="\$\{\w+:-\$app\/bin\/lib\/sh\}"/)
})

test('what needs the command line tools says so at once', () => {
  const installed = ['/opt/homebrew/bin/git', '/usr/local/bin/git', '/opt/local/bin/git'].some(existsSync)
  for (const name of readdirSync(NO_XCODE).filter((item) => item !== 'git' || !installed)) {
    const { status, stderr } = spawnSync(name, ['--version'], { env: { PATH: `${NO_XCODE}:${FINDER}` }, encoding: 'utf8' })
    assert.equal(status, 127, name)
    assert.match(stderr, new RegExp(`^${name.replaceAll('+', '\\+')}: not .*xcode-select --install`))
  }
})

test('plugins of another pnpm are installed again, or stay as they were', async (t) => {
  const dir = tempFolder(t)
  const profile = join(dir, 'profile')
  const pnpm = join(dir, 'pnpm/bin/pnpm.mjs')
  write(join(dir, 'pnpm/package.json'), '{"version":"11.29.1"}')
  const modules = (major) => JSON.stringify({ layoutVersion: 5, storeDir: `/Users/me/Library/pnpm/store/v${major}`, virtualStoreDir: '.pnpm' }, null, 2)
  const setUp = (major) => {
    rmSync(profile, { recursive: true, force: true })
    write(join(profile, 'package.json'), '{"dependencies":{"own":"link:/own","plugin":"1.0.0"}}')
    write(join(profile, 'pnpm-lock.yaml'), 'old lock')
    write(join(profile, 'node_modules/.modules.yaml'), modules(major))
    write(join(profile, 'node_modules/plugin/index.js'), 'old')
  }
  const lines = []
  const repair = (options) => { lines.length = 0; return repairProfile(profile, { pnpm, log: (line) => lines.push(line), ...options }) }
  const plugin = () => readFileSync(join(profile, 'node_modules/plugin/index.js'), 'utf8')
  const intact = () => { assert.equal(plugin(), 'old'); assert.equal(installedBy(profile), '10'); assert.equal(readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8'), 'old lock'); assert.deepEqual(readdirSync(profile).sort(), ['node_modules', 'package.json', 'pnpm-lock.yaml']) }
  const half = `import fs from 'node:fs'; if (process.argv[2] === 'view') process.exit(1); fs.mkdirSync('node_modules/half', { recursive: true }); fs.writeFileSync('pnpm-lock.yaml', 'new lock');`

  assert.equal(installedBy(dir), undefined, 'a profile without plugins')
  await repair()
  setUp(11)
  write(pnpm, 'process.exit(9)')
  await repair()
  assert.deepEqual(lines, [], 'nothing to do')

  setUp(10)
  writeFileSync(pnpm, `${half} process.exit(1)`)
  await repair()
  intact()
  assert.match(lines.at(-1), /\(1\); trying again at the next start/)
  writeFileSync(pnpm, `${half} setInterval(() => {}, 1000)`)
  await repair({ timeoutMs: 1_500 })
  intact()
  // The question before the repair gets no answer. Nothing is touched then.
  writeFileSync(pnpm, `if (process.argv[2] !== 'view') { process.exit(9) } setInterval(() => {}, 1000)`)
  await repair({ answerMs: 1_500 })
  intact()
  assert.match(lines.at(-1), /does not answer/)

  writeFileSync(pnpm, `import fs from 'node:fs'
    if (process.argv[2] === 'view') process.exit(1)
    if (process.argv[2] !== 'install' || fs.existsSync('node_modules')) process.exit(3)
    fs.mkdirSync('node_modules/plugin', { recursive: true })
    fs.writeFileSync('node_modules/plugin/index.js', 'new')
    fs.writeFileSync('node_modules/.modules.yaml', ${JSON.stringify(modules(11))})`)
  await repair()
  assert.equal(plugin(), 'new')
  assert.equal(installedBy(profile), '11')
  assert.deepEqual(readdirSync(profile).sort(), ['node_modules', 'package.json', 'pnpm-lock.yaml'])

  // The app is ended after the repair, while the old packages are being deleted.
  setUp(10)
  const cut = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    const remove = fs.rmSync
    fs.rmSync = (path, ...rest) => {
      if (!fs.existsSync(path + '/plugin')) return remove(path, ...rest)
      remove(path + '/plugin', { recursive: true })
      process.kill(process.pid, 'SIGKILL')
    }
    syncBuiltinESMExports()
    const { repairProfile } = await import(${JSON.stringify(new URL('../../../kernel/repair.mjs', import.meta.url).href)})
    await repairProfile(${JSON.stringify(profile)}, { pnpm: ${JSON.stringify(pnpm)} })`], { encoding: 'utf8' })
  assert.equal(cut.signal, 'SIGKILL', cut.stderr)
  undoRepair(profile)
  assert.equal(plugin(), 'new')
  assert.equal(installedBy(profile), '11')
  assert.deepEqual(readdirSync(profile).sort(), ['node_modules', 'package.json', 'pnpm-lock.yaml'], 'the rest is deleted')

  // The app was ended in the middle of a repair.
  write(join(profile, '.node_modules-before-repair/plugin/index.js'), 'old')
  undoRepair(profile)
  assert.equal(plugin(), 'old')
  assert.equal(existsSync(join(profile, '.node_modules-before-repair')), false)
})
