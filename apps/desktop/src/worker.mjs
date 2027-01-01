/** Starts and stops the process that downloads kernels, for the updates and for the first start. */
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { openLog } from './host.mjs'
import { bareEnvironment, fileTrouble } from './platform.mjs'
import { buildsUrl } from './test-builds.mjs'
import { wantsTest } from './test-version.mjs'
import { NPM, onThisComputer } from './versions.mjs'

const STOP_TIMEOUT_MS = 12_000
/** What the update process may need from the user's environment: the way to the network, and nothing with a secret in it. */
const PASSED_ON = ['HOME', 'XDG_DATA_HOME', 'TMPDIR', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS']

export const registryUrl = (override) => onThisComputer(override) ?? NPM

/**
 * The system's proxy for the update process, which cannot ask the system itself. One in the user's environment wins.
 * @param {string} answer from Electron's `resolveProxy`, for example "PROXY 10.0.0.1:8080; DIRECT"
 */
export function systemProxy(answer, env) {
  if (env.HTTPS_PROXY || env.https_proxy) return {}
  for (const entry of answer.split(';')) {
    const [kind, host] = entry.trim().split(/\s+/)
    if (kind === 'DIRECT') return {}
    // Node cannot use a SOCKS proxy.
    if (host && ['PROXY', 'HTTPS'].includes(kind)) return { HTTPS_PROXY: `${kind === 'PROXY' ? 'http' : 'https'}://${host}` }
  }
  return {}
}

/**
 * @param {object} options
 * @param {{ resolveProxy: (url: string) => Promise<string> }} options.session Electron's, which knows the system's proxy
 * @param {string} [options.registry] another registry, for tests
 * @param {string} [options.builds] another place for the test versions, for tests
 * @param {{ mode: 'update' | 'first' | 'again', active?: string, force?: boolean }} options.task see update-worker.mjs
 * @param {(status: any) => void} options.onStatus each message, and at the end the result
 * @returns {{ stop: () => Promise<void>, closed: Promise<any> }} `closed`: the result, or undefined when it was stopped
 */
export function startWorker({ session, paths, appFolder, build, registry, builds = process.env.FISHBALL_TEST_BUILDS, task, onStatus }) {
  const url = registryUrl(registry)
  const test = wantsTest(paths)
  let child
  let stopping = false
  const closed = session.resolveProxy(test ? buildsUrl(builds) : url).catch(() => 'DIRECT').then(async (proxy) => {
    if (stopping) return undefined
    mkdirSync(paths.root, { recursive: true, mode: 0o700 })
    const log = openLog(paths.updateLog)
    const env = Object.fromEntries(PASSED_ON.flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]]])))
    child = spawn(process.execPath, [join(appFolder, 'src/update-worker.mjs')], {
      cwd: paths.root,
      env: {
        ...bareEnvironment(), ...env, ...systemProxy(proxy, process.env), ELECTRON_RUN_AS_NODE: '1', NODE_USE_ENV_PROXY: '1',
        // For about 50,000 small files. Where a virus scanner looks at each one, four at a time take minutes.
        UV_THREADPOOL_SIZE: '32',
        FISHBALL_UPDATE: JSON.stringify({ app: appFolder, registry: url, build, ...test && { builds: buildsUrl(builds) }, ...task }),
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    })
    for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on('line', (line) => log.write(line + '\n'))
    let result
    child.on('message', (message) => {
      if (['staging', 'downloading', 'checking'].includes(message.kind)) onStatus(message)
      else result = message
    })
    child.on('error', () => {})
    await new Promise((done) => child.once('close', done))
    log.end()
    if (stopping) return undefined
    result ??= { kind: 'error' }
    onStatus(result)
    return result
  }).catch((error) => {
    if (stopping) return undefined
    console.error(`the download could not start: ${error.message}`)
    const result = { kind: fileTrouble(error) ?? 'error', folder: paths.root }
    onStatus(result)
    return result
  })
  return {
    closed,
    async stop() {
      stopping = true
      // Without its connection it stops the host that it checks. Windows has no signal for that.
      if (process.platform === 'win32' && child?.connected) child.disconnect()
      else child?.kill('SIGTERM')
      const force = setTimeout(() => child?.kill('SIGKILL'), STOP_TIMEOUT_MS)
      await closed
      clearTimeout(force)
    },
  }
}
