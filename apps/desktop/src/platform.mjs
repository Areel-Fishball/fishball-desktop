/**
 * What differs between macOS, Linux and Windows, in one place: where data goes, what a child process needs from the
 * environment, how a folder is copied, and how a file is renamed while something else looks at it. No Electron API here.
 */
import { execFile } from 'node:child_process'
import { renameSync, statfsSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/**
 * The folder for the data of applications. Built from the environment, not from the system's APIs: those can answer with the
 * account's real home even when the app was started with another one.
 */
export function supportFolder(env = process.env, platform = process.platform) {
  const { isAbsolute, join } = platform === 'win32' ? win32 : posix
  const home = [env.HOME, platform === 'win32' ? env.USERPROFILE : undefined].find((path) => path && isAbsolute(path)) ?? homedir()
  // Local and not Roaming: a kernel takes about 0.8 GB, and a company's PC would copy Roaming to a server.
  if (platform === 'win32') return env.LOCALAPPDATA && isAbsolute(env.LOCALAPPDATA) ? env.LOCALAPPDATA : join(home, 'AppData', 'Local')
  if (platform === 'darwin') return join(home, 'Library', 'Application Support')
  return env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : join(home, '.local', 'share')
}

/** Windows programs, PowerShell and Node's own network code among them, do not work without these. None holds a secret. */
const WINDOWS_NEEDS = ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS']

/** An environment with nothing of the user's: only what every program needs, and the PATH of the system itself. */
export function bareEnvironment(env = process.env, platform = process.platform) {
  if (platform !== 'win32') return { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
  const root = env.SystemRoot ?? 'C:\\Windows'
  const needed = Object.fromEntries(WINDOWS_NEEDS.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]])))
  return { ...needed, PATH: [`${root}\\System32`, root, `${root}\\System32\\WindowsPowerShell\\v1.0`].join(';') }
}

/** The same, with another home folder: for a DSH that must not touch the user's data. */
export const temporaryHome = (home, env = process.env, platform = process.platform) => (platform === 'win32'
  ? { ...bareEnvironment(env, platform), HOME: home, USERPROFILE: home, APPDATA: win32.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: win32.join(home, 'AppData', 'Local') }
  : { ...bareEnvironment(env, platform), HOME: home })

/** What is free where this folder is, in bytes. When that cannot be found out, nothing is known to be wrong. */
export function freeSpace(folder) {
  try { const { bavail, bsize } = statfsSync(folder); return bavail * bsize } catch { return Infinity }
}
export const isDiskFull = (error) => ['ENOSPC', 'EDQUOT'].includes(error?.code)
const REFUSED = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EEXIST', 'ELOOP'])
/**
 * What trouble with files is called in a status of the download, or undefined for any other. A connection can be refused with the same codes, but
 * its error names no file.
 */
export function fileTrouble(error) {
  if (isDiskFull(error)) return 'space'
  return REFUSED.has(error?.code) && error.path !== undefined && !error.syscall?.startsWith('spawn') ? 'folder' : undefined
}

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY'])
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** Windows refuses to rename what a virus scanner or an indexer has open, usually for less than a second. Waits about 11 s at most. */
export function renameWithRetry(from, to, { platform = process.platform, rename = renameSync, wait = pause } = {}) {
  for (let tried = 1; ; tried++) {
    try { return rename(from, to) } catch (error) {
      if (platform !== 'win32' || !BUSY.has(error.code) || tried > 10) throw error
      wait(tried * 200)
    }
  }
}
