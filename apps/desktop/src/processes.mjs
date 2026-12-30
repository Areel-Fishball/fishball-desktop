/** Finds and stops the processes that belong to one DSH host. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { join, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'

const run = promisify(execFile)
const MAX_OUTPUT = { maxBuffer: 16 * 1024 * 1024 }

/** @typedef {{ pid: number, ppid: number, started: number, path: string }} Process */

/** @returns {Process[]} */
export function parseProcesses(table) {
  return table.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.+?)\s*$/.exec(line)
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), started: Date.parse(match[3]), path: match[4] }] : []
  })
}

/** When this Linux was started, in seconds. Read once: it moves a little when the clock is corrected. */
let bootTime
const proc = (file) => { try { return readFileSync(`/proc/${file}`, 'utf8') } catch { return '' } }

/** From /proc, as `ps` on Linux gives only the first 15 letters of a name. `/proc` counts in hundredths of a second. */
function listLinuxProcesses() {
  bootTime ??= Number(/^btime (\d+)$/m.exec(proc('stat'))?.[1])
  return readdirSync('/proc').filter((name) => /^\d+$/.test(name)).flatMap((pid) => {
    // The name in brackets can hold anything, so read on from the last bracket.
    const stat = proc(`${pid}/stat`)
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    // Another user's process does not say what it runs.
    let path
    try { path = readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, '') } catch { return [] }
    return [{ pid: Number(pid), ppid: Number(fields[1]), started: (bootTime + Math.ceil(Number(fields[19]) / 100)) * 1000, path }]
  })
}

const WINDOWS_LIST = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,ExecutablePath | Where-Object { $_.ExecutablePath } |
  ForEach-Object { "$($_.ProcessId)|$($_.ParentProcessId)|$(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds())|$($_.ExecutablePath)" }`

/** @returns {Process[]} */
export const parseWindowsProcesses = (table) => table.split(/\r?\n/).flatMap((line) => {
  const match = /^(\d+)\|(\d+)\|(\d+)\|(.+)$/.exec(line)
  return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), started: Number(match[3]), path: match[4] }] : []
})

/** Windows has no small program for this, and starting PowerShell takes a good part of a second. */
async function listWindowsProcesses() {
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_LIST], { ...MAX_OUTPUT, windowsHide: true })
  return parseWindowsProcesses(stdout)
}

/** Ends a process that does not answer, with all below it. */
export function endTreeOnWindows(pid) {
  if (pid === undefined) return
  execFile(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {})
}

const SYSTEM_LISTS = { linux: listLinuxProcesses, win32: listWindowsProcesses }

/** Every process of this user, with the full path of its executable. On an overloaded Mac `ps` can fail for a moment. */
export async function listProcesses(ps = '/bin/ps', tries = 4) {
  if (SYSTEM_LISTS[process.platform]) return SYSTEM_LISTS[process.platform]()
  try {
    const { stdout } = await run(ps, ['-xww', '-o', 'pid=,ppid=,lstart=,comm='], { ...MAX_OUTPUT, env: { LC_ALL: 'C' } })
    return parseProcesses(stdout)
  } catch (error) {
    if (tries <= 1) throw error
    await sleep(250)
    return listProcesses(ps, tries - 1)
  }
}

/** The process and everything below it, by parent links. */
export function treeOf(processes, pid) {
  const tree = processes.filter((item) => item.pid === pid)
  // Windows keeps the number of a parent that is gone, and gives it to a new process, which is younger than the child.
  for (const parent of tree) tree.push(...processes.filter((item) => item.ppid === parent.pid && (process.platform !== 'win32' || item.started >= parent.started) && !tree.includes(item)))
  return tree
}

/**
 * Folders whose executables are ours: the app's packages, and the copy of DSH's computer-use helper. That helper
 * refuses to run inside another app, so it copies itself to the account's Application Support folder, whatever HOME
 * says, in a folder named after its own hash. The name alone would match helpers of other DSH versions.
 * @param {string} packages the app's `node_modules`, as a real path
 */
export function ownFolders(packages) {
  const builds = join(packages, '@deepseek-ai/dsh-cua-macos/native/bin', `darwin-${process.arch}`)
  try {
    const { bundle } = JSON.parse(readFileSync(join(builds, 'current.json'), 'utf8'))
    const helper = readFileSync(join(builds, bundle, 'DSH Computer Use.app/Contents/MacOS/dsh-cua-native'))
    const key = createHash('sha256').update(helper).digest('hex')
    return [packages + sep, `/DeepSeek Harness/Computer Use/${key}/`]
  } catch {
    return [packages + sep] // this DSH version ships no such helper
  }
}

/**
 * macOS gives a process without a parent to process 1, and Linux often to the user's own systemd. Windows leaves it the old
 * number, which belongs to nobody or to a younger process.
 */
function isOrphan(processes, item) {
  if (item.ppid === 1) return true
  if (process.platform === 'darwin') return false
  const parent = processes.find((other) => other.pid === item.ppid)
  return process.platform === 'win32' ? !parent || parent.started > item.started : /\/systemd$/.test(parent?.path ?? '')
}

/** Processes from our folders that have no parent left and are not older than our host. */
export const detachedFrom = (processes, [packages, helper], since) => processes.filter((item) => (
  isOrphan(processes, item) && item.started >= since && (item.path.startsWith(packages) || (helper !== undefined && item.path.includes(helper)))
))

/**
 * Processes connected to a Unix socket of `pid`, from `lsof -U -F pdn`: a socket has a device number, and a
 * connected one names its peer's.
 */
export function socketPeers(listing, pid) {
  const sockets = []
  let owner
  let device
  for (const line of listing.split('\n')) {
    const value = line.slice(1)
    if (line[0] === 'p') owner = Number(value)
    else if (line[0] === 'd') device = value
    else if (line[0] === 'n') sockets.push({ owner, device, peer: value.startsWith('->') ? value.slice(2) : undefined })
  }
  const own = new Set(sockets.filter((item) => item.owner === pid).map((item) => item.device))
  return [...new Set(sockets.filter((item) => item.owner !== pid && own.has(item.peer)).map((item) => item.owner))]
}

/**
 * Leaves out processes that someone is still connected to. All DSH installations with the same helper build share
 * one helper, so after our host is gone a connected one belongs to somebody else and ends with them.
 */
export async function withoutClients(processes) {
  // Only the Mac has that helper.
  if (processes.length === 0 || process.platform !== 'darwin') return processes
  // lsof also exits with 1 when it merely could not read some process.
  const listing = await run('/usr/sbin/lsof', ['-nP', '-U', '-F', 'pdn'], MAX_OUTPUT).then((r) => r.stdout, (error) => error.stdout ?? '')
  return processes.filter((item) => socketPeers(listing, item.pid).length === 0)
}

/** Still the same process, not a new one that got its number. */
const survivors = (processes, wanted) => wanted.filter((item) => processes.some((now) => now.pid === item.pid && now.started === item.started))

/**
 * Wait for the rest of a stopped host to end, then end what is left.
 * @param {Process[]} tree the host's process tree, taken before it was stopped
 * @param {string} packages the app's `node_modules`, as a real path
 * @param {number} since when the host was started
 */
export async function stopRemaining(tree, packages, since, { graceMs = 3_000, termMs = 1_000 } = {}) {
  const folders = ownFolders(packages)
  const remaining = async () => {
    const processes = await listProcesses()
    return [...survivors(processes, tree), ...await withoutClients(detachedFrom(processes, folders, since))]
  }
  const allGone = async (ms) => {
    for (const end = Date.now() + ms; (await remaining()).length > 0; await sleep(100)) if (Date.now() >= end) return false
    return true
  }
  if (await allGone(graceMs)) return
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    for (const { pid } of await remaining()) { try { process.kill(pid, signal) } catch { /* already gone */ } }
    if (await allGone(termMs)) return
  }
}
