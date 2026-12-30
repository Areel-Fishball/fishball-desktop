/** Paths and process helpers shared by the scripts. */
import { spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROFILE_ARGS } from '../../kernel/profile.mjs'

export const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '')
export const DEFAULT_DSH_HOME = join(ROOT, '.dev', 'dsh')
/** The pinned Node: the system one may be too old for DSH. */
const NODE = join(ROOT, 'node_modules/node/bin', process.platform === 'win32' ? 'node.exe' : 'node')
const DSH_BIN = join(ROOT, 'node_modules/@deepseek-ai/dsh/lib/bin.js')

/** Follow links even when the last folders do not exist yet. */
function realPath(path) {
  if (existsSync(path)) return realpathSync.native(path)
  const parent = dirname(path)
  return parent === path ? path : join(realPath(parent), basename(path))
}

/** @returns the absolute DSH home, never the user's own. */
export function safeDshHome(path) {
  const home = realPath(resolve(path))
  const own = realPath(join(homedir(), '.dsh'))
  // Compared without case, as macOS file systems usually are.
  if ((home + sep).toLowerCase().startsWith((own + sep).toLowerCase())) throw new Error('refusing to use the real ~/.dsh as DSH_HOME')
  return home
}

/**
 * Start the pinned DSH on the Fishball profile.
 * @param {{ dshHome: string, args?: string[], env?: NodeJS.ProcessEnv } & import('node:child_process').SpawnOptions} options
 */
export function spawnDsh({ dshHome, args = [], env = process.env, ...options }) {
  return spawn(NODE, [DSH_BIN, ...PROFILE_ARGS, ...args], {
    ...options,
    env: { ...env, DSH_HOME: safeDshHome(dshHome) },
  })
}
