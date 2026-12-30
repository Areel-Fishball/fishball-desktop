/**
 * Plugins that an older build of this app installed with the user's own pnpm. A pnpm of another major version refuses to change
 * what this one has linked, so every install and removal would fail. It is installed again once, before DSH starts.
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The file that starts the app's pnpm. The app says where it is. */
const { FISHBALL_PNPM: PNPM } = process.env
/** The user waits for this at a start, so a network that takes connections and then says nothing gets no longer. */
const ANSWER_MS = 10_000
/** A slow network that does answer may need this for a large plugin. The app waits 180 s for the host. */
const TIMEOUT_MS = 120_000
const ASIDE = '.node_modules-before-repair'
/** What is no longer needed. Under this name it is never taken for the packages to go back to, however much of it is left. */
const REPLACED = '.node_modules-replaced'
const LOCKFILE = 'pnpm-lock.yaml'
const read = (file) => { try { return readFileSync(file, 'utf8') } catch { return undefined } }

/** The major version of the pnpm that made a folder's `node_modules`, or undefined. It is part of the store's path. */
export const installedBy = (dir) => /^\s*"?storeDir"?:.*[\\/]v(\d+)["',\s]*$/m.exec(read(join(dir, 'node_modules/.modules.yaml')) ?? '')?.[1]

/** Goes back to the packages from before a repair that failed or was cut short. Call it at every start. */
export function undoRepair(dir) {
  const [modules, aside] = [join(dir, 'node_modules'), join(dir, ASIDE)]
  rmSync(join(dir, REPLACED), { recursive: true, force: true })
  if (!existsSync(aside)) return
  rmSync(modules, { recursive: true, force: true })
  renameSync(aside, modules)
}

/** Runs the app's pnpm and returns how it ended: its exit code, a signal or an error's code. */
const run = (pnpm, args, { stdio, ...options }) => new Promise((done) => {
  const child = spawn(process.execPath, [pnpm, ...args, '--config.fetch-retries=0'],
    { ...options, env: { ...process.env, CI: '1', ELECTRON_RUN_AS_NODE: '1' }, stdio, killSignal: 'SIGKILL' })
  child.once('error', (error) => done(error.code))
  child.once('exit', (code, signal) => done(code ?? signal))
})

/**
 * Without a network this fails. The plugins then stay as they were and still run, and the next start tries again.
 * @param {string} dir the profile
 * @param {string} [pnpm] the file that starts the app's pnpm
 */
export async function repairProfile(dir, { pnpm = PNPM, answerMs = ANSWER_MS, timeoutMs = TIMEOUT_MS, log = console.error } = {}) {
  const old = installedBy(dir)
  if (!old || !pnpm || !existsSync(pnpm)) return
  const [major] = JSON.parse(readFileSync(join(pnpm, '../../package.json'), 'utf8')).version.split('.')
  if (old === major) return
  log(`the plugins were installed by pnpm ${old}, installing them again with pnpm ${major}`)
  const later = (why) => log(`the plugins could not be installed again (${why}); trying again at the next start`)
  // pnpm waits for a silent proxy without a limit, and says nothing during a long download. So a small question comes first,
  // and any answer will do, also an error: without a network, all may still be in pnpm's store.
  const { dependencies = {} } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const plugin = Object.keys(dependencies).find((name) => !dependencies[name].startsWith('link:')) ?? 'pnpm'
  if (await run(pnpm, ['view', plugin, 'version'], { cwd: dir, stdio: 'ignore', timeout: answerMs }) === 'SIGKILL') return later('the network does not answer')

  const lock = read(join(dir, LOCKFILE))
  renameSync(join(dir, 'node_modules'), join(dir, ASIDE))
  const code = await run(pnpm, [
    'install', '--prefer-offline', `--config.fetch-timeout=${ANSWER_MS}`,
    // The app's own plugins are in the manifest, but not or with another path in the lockfile. All else stays as it is locked.
    '--no-frozen-lockfile',
    // The versions stay those that already run. A script that was not run before is not the reason to fail now.
    '--config.minimum-release-age=0', '--config.strict-dep-builds=false',
  ], { cwd: dir, stdio: ['ignore', 'inherit', 'inherit'], timeout: timeoutMs })
  if (code === 0 && installedBy(dir) === major) {
    renameSync(join(dir, ASIDE), join(dir, REPLACED))
    rmSync(join(dir, REPLACED), { recursive: true, force: true })
    log('the plugins are installed again')
    return
  }
  undoRepair(dir)
  if (lock !== undefined) writeFileSync(join(dir, LOCKFILE), lock, { mode: 0o600 })
  later(code)
}
