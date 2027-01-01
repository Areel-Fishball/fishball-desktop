/** Starts and stops the DSH host for the app. No Electron API here, so it can be tested with plain Node. */
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { isDiskFull, renameWithRetry } from './platform.mjs'
import { endTreeOnWindows, listProcesses, stopRemaining, treeOf } from './processes.mjs'
import { addTools } from './tools.mjs'
import { INTERFACE } from './versions.mjs'

const HOST = '127.0.0.1'
const URL_LINE = /http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/
/** A start takes seconds. On a busy Mac, or the first time macOS checks new files, it can take much longer. */
const BOOT_TIMEOUT_MS = 180_000
/** The host is up by then and answers at once. */
const WORKS_TIMEOUT_MS = 60_000
/** A crash leaves behind what was started since the last look. */
const LOOK_EVERY_MS = 5_000
/** DSH ends itself after 5 s at the latest. */
const STOP_TIMEOUT_MS = 8_000

/** What the app sends the host on Windows, which has no SIGTERM and would end it in the middle of what it writes. See docs/KERNEL.md. */
export const STOP = 'fishball-stop'

/** The login token opens the whole host, so it never reaches the log. */
export const redact = (line) => line.replace(/(token=)[^\s&"'<>]+/gi, '$1[hidden]')

/** A new log file. The one before it is kept. */
export function openLog(file) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  if (existsSync(file)) renameWithRetry(file, file.replace(/\.log$/, '.previous.log'))
  const stream = createWriteStream(file, { mode: 0o600 })
  // On a full disk the log ends early. That must not end the app.
  stream.on('error', (error) => console.error(`no more is written to ${file}: ${error.message}`))
  return stream
}

/** With less than this the host does not start, and only its log would say why. */
const ALMOST_FULL = 10 * 2 ** 20

/**
 * What the user is told when Fishball cannot run, and the buttons: quit, show the log, download Fishball again, and for a test version the way back to the release.
 * @param {Error} error
 * @param {{ logFile: string, free: number, isChinese?: boolean, isTest?: boolean }} about `free`: bytes on the disk with the data. `isTest`: a test version runs
 */
export function failureText(error, { logFile, free, isChinese = false, isTest = false }) {
  const buttons = isChinese ? ['退出', '退出并显示日志', '重新下载', ...isTest ? ['换回正式版'] : []] : ['Quit', 'Quit and Show Log', 'Download Again', ...isTest ? ['Return to the Release'] : []]
  // An error with a code says itself what is wrong. A host that has just ended does not, and then a full disk is the likely reason, not a certain one.
  const isSure = isDiskFull(error)
  if (isSure || (error.code === undefined && free < ALMOST_FULL)) {
    const log = isSure ? '' : isChinese ? `\n\n如果还是不行，请看日志：\n${logFile}` : `\n\nIf that does not help, see the log file:\n${logFile}`
    return isChinese
      ? { message: '磁盘空间不够，鱼丸无法运行', detail: `请腾出一些空间，再重新打开。${log}`, buttons }
      : { message: 'The disk is full, so Fishball could not run', detail: `Free some space and open it again.${log}`, buttons }
  }
  return isChinese
    ? { message: '鱼丸无法运行', detail: `${error.message}\n\n日志文件：\n${logFile}`, buttons }
    : { message: 'Fishball could not run', detail: `${error.message}\n\nLog file:\n${logFile}`, buttons }
}

const isFree = (port) => new Promise((done) => {
  const server = createServer()
  server.once('error', () => done(false))
  server.listen(port, HOST, () => server.close(() => done(true)))
})

/**
 * The port of the last run when it is still free, else any. The page keeps view settings per origin, and the port is
 * part of the origin.
 */
async function preferredPort(file) {
  try {
    const port = Number(readFileSync(file, 'utf8'))
    if (Number.isInteger(port) && port > 1023 && port < 65_536 && await isFree(port)) return port
  } catch { /* first run */ }
  return 0
}

/**
 * @param {object} options
 * @param {string} options.entry the kernel's host script. What it is given and must do is in docs/KERNEL.md
 * @param {string} options.packages the folder with DSH and our plugins, as a real path
 * @param {string} [options.app] the shell's folder, whose tools the host gets
 * @param {ReturnType<typeof import('./paths.mjs').appPaths>} options.paths
 * @param {boolean} [options.check] the kernel looks at itself first, and says what is wrong
 * @param {boolean} [options.withoutPlugins] this start leaves out the plugins that the user has added
 */
export async function startHost({ entry, packages, app, paths, env = process.env, execPath = process.execPath, check = false, withoutPlugins = false, bootTimeoutMs = BOOT_TIMEOUT_MS }) {
  mkdirSync(paths.dshHome, { recursive: true, mode: 0o700 })
  const log = openLog(paths.hostLog)
  const { NODE_OPTIONS: _ignored, ...inherited } = env
  if (app) await addTools(app, inherited, execPath)
  // Whole seconds, as `ps` reports them.
  const since = Math.floor(Date.now() / 1000) * 1000
  const child = spawn(execPath, [
    entry, '--no-open', '--host', HOST, '--port', String(await preferredPort(paths.portFile)),
  ], {
    // DSH reads a `.env` file in its working folder, so that must not be one the user did not mean for it.
    cwd: paths.dshHome,
    env: { ...inherited, DSH_HOME: paths.dshHome, FISHBALL_INTERFACE: String(INTERFACE), ...check && { FISHBALL_CHECK: '1' }, ...withoutPlugins && { FISHBALL_WITHOUT_PLUGINS: '1' }, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  })

  const exited = new Promise((done) => {
    child.once('error', (error) => done(`could not be started (${error.code ?? 'unknown error'})`))
    child.once('exit', (code, signal) => done(signal ? `was stopped by ${signal}` : `ended with code ${code}`))
  })
  const announced = new Promise((done) => {
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on('line', (line) => {
        log.write(redact(line) + '\n')
        const url = URL_LINE.exec(line)?.[0]
        if (url && stream === child.stdout) done(url)
      })
    }
  })

  const timeout = new AbortController()
  /** The login URL. Rejects with a message that is safe to show. */
  const ready = Promise.race([
    announced,
    exited.then((how) => { throw new Error(`The Fishball host ${how} before it was ready.`) }),
    sleep(bootTimeoutMs, undefined, { signal: timeout.signal })
      .then(() => { throw new Error(`The Fishball host did not start within ${bootTimeoutMs / 1000} seconds.`) }),
  ]).finally(() => timeout.abort())
  // Without it only the page's view settings are lost.
  ready.then((url) => writeFileSync(paths.portFile, new URL(url).port)).catch(() => {})

  /** Asks a host that is ready whether Fishball can be used, as its page also loads without it. Rejects with what is wrong. */
  const works = async () => {
    const asked = new AbortController()
    const answer = new Promise((done) => {
      const listen = (message) => { if (Array.isArray(message?.works)) { child.off('message', listen); done(message.works) } }
      child.on('message', listen)
    })
    child.send('fishball-works', () => {})
    const problems = await Promise.race([
      answer, exited.then((how) => [`it ${how}`]),
      sleep(WORKS_TIMEOUT_MS, ['it gave no answer about itself'], { signal: asked.signal }),
    ]).finally(() => asked.abort())
    if (problems.length > 0) throw new Error(`Fishball does not work: ${problems.join('; ')}.`)
  }

  /**
   * What the host has started, as last seen. After a crash nothing says any more what was its own, so it is looked up all the time.
   */
  let started = []
  const look = async () => {
    if (child.pid === undefined || !isRunning()) return
    const processes = await listProcesses().catch(() => [])
    if (processes.some((item) => item.pid === child.pid)) started = treeOf(processes, child.pid)
  }
  const isRunning = () => child.exitCode === null && child.signalCode === null
  /**
   * On Windows a look starts PowerShell, which can take many seconds with a virus scanner. It is not needed either: Node puts what
   * it starts into a job of the system, which ends with it, even after a crash. Only a process started as detached stays, or by a program that is
   * no Node, such as a shell.
   */
  const stopOnWindows = async () => {
    // Windows may have given its number to another program by now.
    if (!isRunning()) return void log.end()
    // Without its channel the host stops by itself, or has ended and Node will say so in a moment.
    if (child.connected) child.send(STOP, () => {})
    // Until Node says so it keeps hold of the process, and Windows does not give its number away.
    const force = setTimeout(() => endTreeOnWindows(child.pid), STOP_TIMEOUT_MS)
    await exited
    clearTimeout(force)
    log.end()
  }
  const looking = new AbortController()
  exited.then(() => looking.abort())
  void (async () => {
    while (isRunning() && process.platform !== 'win32') {
      await look()
      await sleep(LOOK_EVERY_MS, undefined, { ref: false, signal: looking.signal }).catch(() => {})
    }
  })()

  let stopping
  /** Stop the host and everything it started. */
  const stop = () => stopping ??= process.platform === 'win32' ? stopOnWindows() : (async () => {
    // It must be stopped even when nothing can be found out about it.
    await look()
    const processes = isRunning() ? [] : await listProcesses().catch(() => [])
    // After a crash, also what those have started since.
    const same = (item) => processes.some((now) => now.pid === item.pid && now.started === item.started)
    const tree = [...started, ...started.filter(same).flatMap((item) => treeOf(processes, item.pid).slice(1))]
    child.kill('SIGTERM')
    const force = setTimeout(() => child.kill('SIGKILL'), STOP_TIMEOUT_MS)
    await exited
    clearTimeout(force)
    await stopRemaining(tree, packages, since)
    log.end()
  })()

  return { child, ready, works, exited, stop }
}
