/**
 * Where a DSH of this app keeps its external agents. The plugin dsh-ntr, which Fishball installs when asked, runs them.
 *
 * It keeps its agents and their sessions in one file for the whole computer, reads it once at the start and writes it whole, so two DSHs that run at once undo each other's
 * changes. So Fishball's DSH and the local DSH have a folder each in their own home, which goes with it into a backup and is removed with it. The agents that the user has
 * already are copied there once.
 */
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** dsh-ntr's own names (0.9.2, `state-paths`). */
const VARIABLE = 'DSH_NTR_STATE_DIR'
const COMMON = ['.dsh', 'dsh-ntr']
const LIST = 'agents.json'

/** Gives the DSH at `home` its folder, in `env`, after the copy. A copy that fails costs the user only setting up the agents again. */
export function ownAgentsFolder(home, env = process.env, log = console.error) {
  const folder = join(home, 'dsh-ntr')
  const list = join(folder, LIST)
  const theirs = join(env[VARIABLE] || join(homedir(), ...COMMON), LIST)
  env[VARIABLE] = folder
  try {
    if (existsSync(list) || !existsSync(theirs)) return
    // The file can hold keys that an agent's program needs.
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    copyFileSync(theirs, `${list}.copy`)
    renameSync(`${list}.copy`, list)
  } catch (error) {
    rmSync(`${list}.copy`, { force: true })
    log(`the external agents were not copied: ${error.message}`)
  }
}
