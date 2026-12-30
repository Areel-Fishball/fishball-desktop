import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { bareEnvironment, renameWithRetry, supportFolder, temporaryHome } from '../src/platform.mjs'
import { listProcesses, parseWindowsProcesses } from '../src/processes.mjs'
import { npmGlobals, toolPath } from '../src/tools.mjs'

test('each system has its own place for data', () => {
  assert.equal(supportFolder({ HOME: '/h' }, 'darwin'), '/h/Library/Application Support')
  assert.equal(supportFolder({ HOME: '/h' }, 'linux'), '/h/.local/share')
  assert.equal(supportFolder({ HOME: '/h', XDG_DATA_HOME: '/data' }, 'linux'), '/data')
  assert.equal(supportFolder({ HOME: '/h', XDG_DATA_HOME: 'relative' }, 'linux'), '/h/.local/share', 'the specification says to ignore it')
  assert.equal(supportFolder({ USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'D:\\Local' }, 'win32'), 'D:\\Local')
  assert.equal(supportFolder({ USERPROFILE: 'C:\\Users\\me' }, 'win32'), 'C:\\Users\\me\\AppData\\Local')
})

test('a clean environment has what Windows needs, and no secret', () => {
  const windows = { SystemRoot: 'C:\\Windows', TEMP: 'C:\\T', LOCALAPPDATA: 'C:\\L', ANTHROPIC_API_KEY: 'x', PATH: 'C:\\mine' }
  const env = bareEnvironment(windows, 'win32')
  assert.equal(env.SystemRoot, 'C:\\Windows')
  assert.match(env.PATH, /^C:\\Windows\\System32;C:\\Windows;/)
  assert.ok(!('ANTHROPIC_API_KEY' in env) && !env.PATH.includes('mine'))
  assert.deepEqual(bareEnvironment(windows, 'linux'), { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' })
  const home = temporaryHome('C:\\Temp\\home', windows, 'win32')
  assert.equal(supportFolder(home, 'win32'), 'C:\\Temp\\home\\AppData\\Local', 'the real folder is out of reach')
})

test('a file that is busy on Windows is renamed a little later', () => {
  const busy = Object.assign(new Error('busy'), { code: 'EPERM' })
  let calls = 0
  const waits = []
  const rename = () => { if (++calls < 4) throw busy }
  renameWithRetry('a', 'b', { platform: 'win32', rename, wait: (ms) => waits.push(ms) })
  assert.deepEqual(waits, [200, 400, 600])
  calls = 0
  assert.throws(() => renameWithRetry('a', 'b', { platform: 'darwin', rename, wait: assert.fail }), { code: 'EPERM' })
  assert.throws(() => renameWithRetry('a', 'b', { platform: 'win32', rename: () => { throw Object.assign(new Error(), { code: 'ENOENT' }) }, wait: assert.fail }), { code: 'ENOENT' })
})

test('processes are found with their full path', async (t) => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  t.after(() => child.kill('SIGKILL'))
  const before = Date.now()
  const own = (await listProcesses()).find((item) => item.pid === child.pid)
  assert.equal(own.ppid, process.pid)
  assert.equal(realpathSync(own.path), realpathSync(process.execPath))
  assert.ok(Math.abs(own.started - before) < 5_000)
  assert.deepEqual(parseWindowsProcesses('12|4|1798179112789|C:\\Program Files\\a|b.exe\r\n\r\nnoise\r\n'),
    [{ pid: 12, ppid: 4, started: 1798179112789, path: 'C:\\Program Files\\a|b.exe' }])
})

test('the app\'s tools come last on every system', () => {
  assert.equal(toolPath('C:\\App', 'C:\\Windows;C:\\git', { xcodeTools: true, globals: 'C:\\L\\npm', platform: 'win32' }), 'C:\\Windows;C:\\git;C:\\App\\bin-windows;C:\\L\\npm')
  assert.equal(toolPath('/app', '/usr/bin', { xcodeTools: true, globals: '/g', platform: 'linux' }), '/usr/bin:/app/bin:/g/bin')
  assert.equal(npmGlobals('win32'), '${LOCALAPPDATA}\\fishball-desktop\\npm')
  assert.equal(npmGlobals('darwin'), '${HOME}/Library/Application Support/fishball-desktop/npm')
})
