/**
 * The external agents of the local DSH. The plugin dsh-ntr runs them, when the user has pressed "Install DSH-NTR" in Fishball.
 *
 * It keeps its agents in one file for the whole computer, and two DSHs that run at once overwrite each other's changes. So the local DSH has a folder of
 * its own, which goes with it into a backup and is removed with it. The agents that the user has already are copied there once.
 */
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** dsh-ntr's own names (0.9.2, `state-paths`). */
const VARIABLE = 'DSH_NTR_STATE_DIR'
const COMMON = ['.dsh', 'dsh-ntr']
const LIST = 'agents.json'

/** The environment that gives the local DSH at `home` its folder, after the copy. A copy that fails costs the user only setting up the agents again. */
export function agentsFolder(home: string, env: NodeJS.ProcessEnv, log: (message: string) => void): NodeJS.ProcessEnv {
  const folder = join(home, 'dsh-ntr')
  const list = join(folder, LIST)
  const theirs = join(env[VARIABLE] || join(homedir(), ...COMMON), LIST)
  try {
    if (!existsSync(list) && existsSync(theirs)) {
      // The file can hold keys that an agent's program needs.
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      copyFileSync(theirs, `${list}.copy`)
      renameSync(`${list}.copy`, list)
    }
  } catch (error) {
    rmSync(`${list}.copy`, { force: true })
    log(`the external agents were not copied to the local DSH: ${(error as Error).message}`)
  }
  return { [VARIABLE]: folder }
}
