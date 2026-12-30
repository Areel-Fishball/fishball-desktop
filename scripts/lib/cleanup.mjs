/**
 * Ends what a test or script has started, however that ends itself: normally, by a failure, a timeout, Ctrl-C or even
 * SIGKILL. `track` starts this file as a guard of its own, which waits for the pipe from its parent to close. It only
 * knows processes by the PIDs it is told, and by what those have started.
 */
import { execFileSync, spawn } from 'node:child_process'
import { readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { appPaths } from '../../apps/desktop/src/paths.mjs'
import { listProcesses, treeOf } from '../../apps/desktop/src/processes.mjs'

const keyOf = (item) => `${item.pid} ${item.started}`
const signal = (pid, name) => { try { process.kill(pid, name) } catch { /* already gone */ } }

/** Ends a process and everything below it. It may first quit in its own way, as the app does with its host. */
export async function endTree(pid, graceMs = 12_000) {
  const tree = new Map()
  const left = async () => {
    const processes = await listProcesses()
    // The number may belong to another process by now.
    const root = tree.size === 0 || processes.some((item) => item.pid === pid && tree.has(keyOf(item)))
    for (const item of root ? treeOf(processes, pid) : []) tree.set(keyOf(item), item)
    return processes.filter((item) => tree.has(keyOf(item)))
  }
  if ((await left()).length === 0) return
  signal(pid, 'SIGTERM')
  for (const end = Date.now() + graceMs; Date.now() < end; await sleep(200)) if ((await left()).length === 0) return
  for (const item of await left()) signal(item.pid, 'SIGKILL')
}

/** The app that runs on a temporary home now. After a restart by itself it is no child of the test any more. */
export function appOn(home) {
  try {
    const pid = Number(readlinkSync(join(appPaths({ HOME: home }).userData, 'SingletonLock')).split('-').at(-1))
    const command = execFileSync('/bin/ps', ['-wwE', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
    return `${command.trim()} `.includes(` HOME=${home} `) ? pid : undefined
  } catch { return undefined }
}

/**
 * Ends this process when the command it is part of was ended: `node --test` runs each file in a process of its own, and
 * npm runs a script through a shell. Neither passes on every signal. Those between us and the one that is gone end too.
 */
function followParents() {
  const parents = [process.ppid]
  try {
    const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8' }).trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number))
    const byPid = new Map(rows.map(([pid, ppid, group]) => [pid, { ppid, group }]))
    const { group } = byPid.get(process.pid)
    for (let pid = byPid.get(process.ppid).ppid; byPid.get(pid)?.group === group; pid = byPid.get(pid).ppid) parents.push(pid)
  } catch { /* then only the nearest one */ }
  const isGone = (pid) => { try { process.kill(pid, 0); return false } catch (error) { return error.code === 'ESRCH' } }
  setInterval(() => {
    const gone = parents.findIndex(isGone)
    if (gone === -1) return
    for (const pid of parents.slice(0, gone)) signal(pid, 'SIGTERM')
    process.exit(1)
  }, 1_000).unref()
}

let guard
/**
 * @param {number | undefined} pid a process that was just started
 * @param {string} [home] the temporary home of an app, which may start itself again
 */
export function track(pid, home) {
  if (pid === undefined) return
  if (!guard) {
    // Not in our process group, so that Ctrl-C does not end it too.
    guard = spawn(process.execPath, [import.meta.filename], { stdio: ['pipe', 'ignore', 'ignore'], detached: true })
    guard.on('error', () => {})
    guard.stdin.on('error', () => {})
    guard.unref()
    guard.stdin.unref()
    followParents()
  }
  guard.stdin.write(`${JSON.stringify({ pid, home })}\n`)
}

if (import.meta.main) {
  const tracked = []
  for await (const line of createInterface({ input: process.stdin })) {
    const { pid, home } = JSON.parse(line)
    tracked.push({ pid, home, started: listProcesses().then((all) => all.find((item) => item.pid === pid)?.started) })
  }
  await Promise.all(tracked.map(async ({ pid, home, started }) => {
    const start = await started
    if (start !== undefined && (await listProcesses()).some((item) => item.pid === pid && item.started === start)) await endTree(pid)
    const again = home && appOn(home)
    if (again) await endTree(again)
  }))
}
